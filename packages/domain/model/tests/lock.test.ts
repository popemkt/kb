import { describe, expect, test } from "bun:test";
import {
  LOCK_KEEPS_OPTION_IDS,
  SYSTEM_IDS,
  TRASH_FIELDS,
  StoreState,
  extensionNodeId,
  fieldValueLockOf,
  lockNodeId,
  lockOf,
  lockTxRefusal,
  locksOn,
  nodeLockOf,
  valueLocksOf,
  writeRefusalMessage,
  writeRefusalOf,
  type KbNode,
  type LockAspect,
  type NodeId,
  type PropValue,
} from "../src/index.ts";

const AT = "2026-12-15T00:00:00.000Z";
const KITTY = extensionNodeId("kitty");
const OTHER = extensionNodeId("other");
const refValue = (id: NodeId): PropValue => ({ t: "ref", v: id });
const strValue = (v: string): PropValue => ({ t: "str", v });

function node(
  id: NodeId,
  text = id,
  props: Record<NodeId, PropValue[]> = {},
  children: NodeId[] = [],
  order?: string,
): KbNode {
  return {
    id,
    text,
    props,
    children,
    ...(order === undefined ? {} : { order }),
    createdAt: AT,
    updatedAt: AT,
  };
}

function lockNode(
  id: NodeId,
  holder: NodeId,
  keeps: readonly LockAspect[],
  options: { readonly fields?: readonly NodeId[]; readonly edit?: string } = {},
): KbNode {
  return node(id, id, {
    [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.lockTag }],
    [SYSTEM_IDS.lockHolderField]: [{ t: "ref", v: holder }],
    [SYSTEM_IDS.lockKeepsField]: keeps.map((aspect) => ({
      t: "ref",
      v: LOCK_KEEPS_OPTION_IDS[aspect],
    })),
    ...(options.fields === undefined
      ? {}
      : { [SYSTEM_IDS.lockFieldsField]: options.fields.map((field) => ({ t: "ref", v: field })) }),
    ...(options.edit === undefined
      ? {}
      : { [SYSTEM_IDS.lockEditField]: [{ t: "str", v: options.edit }] }),
  });
}

function graph(...nodes: KbNode[]): (id: NodeId) => KbNode | undefined {
  const map = new Map(nodes.map((entry) => [entry.id, entry] as const));
  return (id) => map.get(id);
}

const PERSON = () => false;
const AS_KITTY = (holder: NodeId) => holder === KITTY;
const AS_OTHER = (holder: NodeId) => holder === OTHER;

describe("lock readers", () => {
  test("reads holder, aspects, fields and edit action from a lock node", () => {
    const id = lockNodeId("kitty", "expense");
    const nodeOf = graph(
      node(KITTY, "Kitty"),
      lockNode(id, KITTY, ["node", "fields", "values"], {
        fields: ["f.amount"],
        edit: "ext.kitty.edit",
      }),
    );
    expect(lockOf(id, nodeOf)).toEqual({
      id,
      holder: KITTY,
      keeps: ["node", "fields", "values"],
      fields: ["f.amount"],
      edit: "ext.kitty.edit",
    });
  });

  test("resolves direct locks, tag locks, inherited tag locks and value locks", () => {
    const directLock = lockNode("sys.lock.kitty.direct", KITTY, ["node"]);
    const tagLock = lockNode("sys.lock.kitty.expense", KITTY, ["node", "fields"]);
    const valueLock = lockNode("sys.lock.kitty.amount", KITTY, ["values"]);
    const baseTag = node("t.expense", "expense", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
      [SYSTEM_IDS.locksTaggedField]: [{ t: "ref", v: tagLock.id }],
    });
    const subTag = node("t.travel", "travel", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
      [SYSTEM_IDS.extendsField]: [{ t: "ref", v: baseTag.id }],
    });
    const amountField = node("f.amount", "amount", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }],
      [SYSTEM_IDS.locksValuesField]: [{ t: "ref", v: valueLock.id }],
    });
    const item = node("n.1", "Lunch", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: subTag.id }],
      [SYSTEM_IDS.locksField]: [{ t: "ref", v: directLock.id }],
    });
    const nodeOf = graph(
      node(KITTY, "Kitty"),
      directLock,
      tagLock,
      valueLock,
      baseTag,
      subTag,
      amountField,
      item,
    );

    expect(locksOn(item, nodeOf).map((lock) => lock.id)).toEqual([directLock.id, tagLock.id]);
    expect(valueLocksOf(amountField.id, nodeOf).map((lock) => lock.id)).toEqual([valueLock.id]);
    expect(nodeLockOf(item, nodeOf, "fields")?.id).toBe(tagLock.id);
    expect(fieldValueLockOf(item, amountField.id, nodeOf)?.id).toBe(valueLock.id);
  });

  test("releases locks when the holding extension is switched off", () => {
    const lock = lockNode("sys.lock.kitty.expense", KITTY, ["node", "values"]);
    const disabledKitty = node(KITTY, "Kitty", {
      [SYSTEM_IDS.extensionEnabledField]: [{ t: "bool", v: false }],
    });
    const item = node("n.1", "Lunch", {
      [SYSTEM_IDS.locksField]: [{ t: "ref", v: lock.id }],
    });
    const nodeOf = graph(disabledKitty, lock, item);

    expect(locksOn(item, nodeOf)).toEqual([]);
    expect(
      lockTxRefusal({ upserts: [{ ...item, text: "Dinner" }], removes: [] }, nodeOf, PERSON),
    ).toBeNull();
  });
});

describe("lockTxRefusal — node aspect", () => {
  const lock = lockNode("sys.lock.kitty.expense", KITTY, ["node"], { edit: "ext.kitty.edit" });
  const tag = node("t.expense", "expense", {
    [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
    [SYSTEM_IDS.locksTaggedField]: [{ t: "ref", v: lock.id }],
  });
  const kitty = node(KITTY, "Kitty");
  const expense = node(
    "n.exp",
    "Coffee",
    { [SYSTEM_IDS.typeField]: [{ t: "ref", v: tag.id }] },
    ["n.note"],
    "a0",
  );
  const note = node("n.note", "My note");
  const parent = node("n.parent", "Expenses", {}, ["n.exp", "n.exp2"]);
  const expense2 = node(
    "n.exp2",
    "Taxi",
    { [SYSTEM_IDS.typeField]: [{ t: "ref", v: tag.id }] },
    [],
    "a1",
  );
  const nodeOf = graph(kitty, lock, tag, expense, expense2, note, parent);

  test("refuses text edit, untagging, rank change, delete, reparent and reorder for non-holder", () => {
    expect(
      lockTxRefusal({ upserts: [{ ...expense, text: "Tea" }], removes: [] }, nodeOf, PERSON),
    ).toEqual({
      rule: "kept",
      id: "n.exp",
      lock: lock.id,
      holder: KITTY,
      by: "Kitty",
      part: "text",
      edit: "ext.kitty.edit",
    });

    expect(
      lockTxRefusal({ upserts: [{ ...expense, props: {} }], removes: [] }, nodeOf, PERSON),
    ).toMatchObject({ rule: "kept", id: "n.exp", part: "tags" });

    expect(
      lockTxRefusal({ upserts: [{ ...expense, order: "b0" }], removes: [] }, nodeOf, PERSON),
    ).toMatchObject({ rule: "kept", id: "n.exp", part: "place" });

    // Setting or clearing `order` on a node-locked node is also refused.
    const { order: _dropped, ...unrankedExpense } = expense;
    expect(
      lockTxRefusal({ upserts: [unrankedExpense], removes: [] }, nodeOf, PERSON),
    ).toMatchObject({ rule: "kept", id: "n.exp", part: "place" });
    const unrankedLockNode = node("n.unranked", "Unranked", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: tag.id }],
    });
    expect(
      lockTxRefusal(
        { upserts: [{ ...unrankedLockNode, order: "a0" }], removes: [] },
        graph(kitty, lock, tag, unrankedLockNode),
        PERSON,
      ),
    ).toMatchObject({ rule: "kept", id: "n.unranked", part: "place" });

    // Deletes checked before parent list change so refusal names deleted node.
    expect(
      lockTxRefusal(
        {
          upserts: [{ ...parent, children: ["n.exp2"] }],
          removes: ["n.exp"],
        },
        nodeOf,
        PERSON,
      ),
    ).toMatchObject({ rule: "kept", id: "n.exp", part: "delete" });

    // Reordering locked siblings is refused.
    expect(
      lockTxRefusal(
        { upserts: [{ ...parent, children: ["n.exp2", "n.exp"] }], removes: [] },
        nodeOf,
        PERSON,
      ),
    ).toMatchObject({ rule: "kept", id: "n.exp", part: "place" });

    // Reparenting a locked child out of its parent is refused.
    expect(
      lockTxRefusal(
        { upserts: [{ ...parent, children: ["n.exp2"] }], removes: [] },
        nodeOf,
        PERSON,
      ),
    ).toMatchObject({ rule: "kept", id: "n.exp", part: "place" });

    // Another extension is also refused.
    expect(
      lockTxRefusal({ upserts: [{ ...expense, text: "Tea" }], removes: [] }, nodeOf, AS_OTHER),
    ).toMatchObject({ rule: "kept", id: "n.exp", part: "text" });
  });

  test("allows holder writes for every node mutation", () => {
    expect(
      lockTxRefusal({ upserts: [{ ...expense, text: "Tea" }], removes: [] }, nodeOf, AS_KITTY),
    ).toBeNull();
    expect(
      lockTxRefusal(
        { upserts: [{ ...parent, children: ["n.exp2"] }], removes: ["n.exp"] },
        nodeOf,
        AS_KITTY,
      ),
    ).toBeNull();
  });

  test("refuses creating a new node with a node-locked tag or adding that tag to an unlocked node", () => {
    const forged = node("n.new", "Forged", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: tag.id }],
    });
    expect(lockTxRefusal({ upserts: [forged], removes: [] }, nodeOf, PERSON)).toMatchObject({
      rule: "kept",
      id: "n.new",
      part: "tags",
    });
    expect(lockTxRefusal({ upserts: [forged], removes: [] }, nodeOf, AS_KITTY)).toBeNull();

    const taggedNote: KbNode = {
      ...note,
      props: { [SYSTEM_IDS.typeField]: [{ t: "ref", v: tag.id }] },
    };
    expect(lockTxRefusal({ upserts: [taggedNote], removes: [] }, nodeOf, PERSON)).toMatchObject({
      rule: "kept",
      id: "n.note",
      part: "tags",
    });
  });

  test("allows adding, editing and deleting untagged children under a node-locked node without children aspect", () => {
    const newChild = node("n.note2", "Another note");
    expect(
      lockTxRefusal(
        { upserts: [newChild, { ...expense, children: ["n.note", "n.note2"] }], removes: [] },
        nodeOf,
        PERSON,
      ),
    ).toBeNull();
    expect(
      lockTxRefusal({ upserts: [{ ...note, text: "Edited note" }], removes: [] }, nodeOf, PERSON),
    ).toBeNull();
    expect(
      lockTxRefusal(
        { upserts: [{ ...expense, children: [] }], removes: ["n.note"] },
        nodeOf,
        PERSON,
      ),
    ).toBeNull();

    // Adding an unlocked sibling around locked siblings keeps locked order.
    const freeSibling = node("n.free", "Free");
    expect(
      lockTxRefusal(
        {
          upserts: [freeSibling, { ...parent, children: ["n.exp", "n.free", "n.exp2"] }],
          removes: [],
        },
        nodeOf,
        PERSON,
      ),
    ).toBeNull();
  });
});

describe("lockTxRefusal — children, fields, values and attachment aspects", () => {
  test("children aspect refuses any children list change", () => {
    const lock = lockNode("sys.lock.kitty.folder", KITTY, ["children"]);
    const folder = node(
      "n.folder",
      "Folder",
      { [SYSTEM_IDS.locksField]: [{ t: "ref", v: lock.id }] },
      ["n.a"],
    );
    const nodeOf = graph(node(KITTY, "Kitty"), lock, folder, node("n.a", "a"));

    expect(
      lockTxRefusal(
        { upserts: [{ ...folder, children: ["n.a", "n.b"] }, node("n.b")], removes: [] },
        nodeOf,
        PERSON,
      ),
    ).toMatchObject({ rule: "kept", id: "n.folder", part: "children" });
    expect(
      lockTxRefusal({ upserts: [{ ...folder, text: "Renamed" }], removes: [] }, nodeOf, PERSON),
    ).toBeNull();
  });

  test("fields aspect locks the carried field set while allowing templated slots to fill or clear", () => {
    const lock = lockNode("sys.lock.kitty.shape", KITTY, ["fields"]);
    const tag = node("t.item", "item", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
      [SYSTEM_IDS.fieldsField]: [{ t: "ref", v: "f.amount" }],
      [SYSTEM_IDS.locksTaggedField]: [{ t: "ref", v: lock.id }],
    });
    const item = node("n.item", "Item", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: tag.id }],
      "f.extra": [{ t: "str", v: "kept" }],
    });
    const nodeOf = graph(node(KITTY, "Kitty"), lock, tag, item);

    // Filling a templated field is NOT a field-set change.
    expect(
      lockTxRefusal(
        {
          upserts: [{ ...item, props: { ...item.props, "f.amount": [{ t: "num", v: 12 }] } }],
          removes: [],
        },
        nodeOf,
        PERSON,
      ),
    ).toBeNull();

    // Adding a non-templated field is refused.
    expect(
      lockTxRefusal(
        {
          upserts: [{ ...item, props: { ...item.props, "f.notes": [{ t: "str", v: "hi" }] } }],
          removes: [],
        },
        nodeOf,
        PERSON,
      ),
    ).toMatchObject({ rule: "kept", id: "n.item", part: "fields", field: "f.notes" });

    // Removing a non-templated field is refused.
    expect(
      lockTxRefusal(
        {
          upserts: [{ ...item, props: { [SYSTEM_IDS.typeField]: [{ t: "ref", v: tag.id }] } }],
          removes: [],
        },
        nodeOf,
        PERSON,
      ),
    ).toMatchObject({ rule: "kept", id: "n.item", part: "fields", field: "f.extra" });
  });

  test("values aspect locks scoped or all fields, and field-level sys.f.locks.values locks every node", () => {
    const scopedLock = lockNode("sys.lock.kitty.amount", KITTY, ["values"], {
      fields: ["f.amount"],
    });
    const globalValueLock = lockNode("sys.lock.kitty.extId", KITTY, ["values"]);
    const extIdField = node("f.extId", "External ID", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }],
      [SYSTEM_IDS.locksValuesField]: [{ t: "ref", v: globalValueLock.id }],
    });
    const item = node("n.item", "Item", {
      [SYSTEM_IDS.locksField]: [{ t: "ref", v: scopedLock.id }],
      "f.amount": [{ t: "num", v: 10 }],
      "f.note": [{ t: "str", v: "ok" }],
    });
    const plain = node("n.plain", "Plain");
    const nodeOf = graph(
      node(KITTY, "Kitty"),
      scopedLock,
      globalValueLock,
      extIdField,
      item,
      plain,
    );

    // Covered field is refused.
    expect(
      lockTxRefusal(
        {
          upserts: [{ ...item, props: { ...item.props, "f.amount": [{ t: "num", v: 99 }] } }],
          removes: [],
        },
        nodeOf,
        PERSON,
      ),
    ).toMatchObject({ rule: "kept", id: "n.item", part: "value", field: "f.amount" });

    // Uncovered field on the same node is allowed.
    expect(
      lockTxRefusal(
        {
          upserts: [{ ...item, props: { ...item.props, "f.note": [{ t: "str", v: "changed" }] } }],
          removes: [],
        },
        nodeOf,
        PERSON,
      ),
    ).toBeNull();

    // Field-level value lock refuses writes on any node, including new nodes.
    expect(
      lockTxRefusal(
        {
          upserts: [{ ...plain, props: { "f.extId": [{ t: "str", v: "gcal-1" }] } }],
          removes: [],
        },
        nodeOf,
        PERSON,
      ),
    ).toMatchObject({ rule: "kept", id: "n.plain", part: "value", field: "f.extId" });

    expect(
      lockTxRefusal(
        {
          upserts: [node("n.fresh", "Fresh", { "f.extId": [{ t: "str", v: "gcal-2" }] })],
          removes: [],
        },
        nodeOf,
        PERSON,
      ),
    ).toMatchObject({ rule: "kept", id: "n.fresh", part: "value", field: "f.extId" });

    // Holder may write both.
    expect(
      lockTxRefusal(
        {
          upserts: [{ ...plain, props: { "f.extId": [{ t: "str", v: "gcal-1" }] } }],
          removes: [],
        },
        nodeOf,
        AS_KITTY,
      ),
    ).toBeNull();
  });

  test("attaching or detaching a lock in any attachment field is holder-only", () => {
    const lock = lockNode("sys.lock.kitty.node", KITTY, ["node"]);
    const free = node("n.free", "Free");
    const locked = node("n.locked", "Locked", {
      [SYSTEM_IDS.locksField]: [{ t: "ref", v: lock.id }],
    });
    const nodeOf = graph(node(KITTY, "Kitty"), lock, free, locked);

    // Non-holder attaching
    expect(
      lockTxRefusal(
        {
          upserts: [{ ...free, props: { [SYSTEM_IDS.locksField]: [{ t: "ref", v: lock.id }] } }],
          removes: [],
        },
        nodeOf,
        PERSON,
      ),
    ).toMatchObject({ rule: "kept", id: "n.free", part: "lock", field: SYSTEM_IDS.locksField });

    // Non-holder detaching
    expect(
      lockTxRefusal({ upserts: [{ ...locked, props: {} }], removes: [] }, nodeOf, PERSON),
    ).toMatchObject({ rule: "kept", id: "n.locked", part: "lock", field: SYSTEM_IDS.locksField });

    // Holder attaching & detaching succeeds
    expect(
      lockTxRefusal(
        {
          upserts: [{ ...free, props: { [SYSTEM_IDS.locksField]: [{ t: "ref", v: lock.id }] } }],
          removes: [],
        },
        nodeOf,
        AS_KITTY,
      ),
    ).toBeNull();
    expect(
      lockTxRefusal({ upserts: [{ ...locked, props: {} }], removes: [] }, nodeOf, AS_KITTY),
    ).toBeNull();
  });

  test("deleting an active lock carrier or dropping an extends edge to one is holder-only (and released when holder is off)", () => {
    const tagLock = lockNode("sys.lock.kitty.expense", KITTY, ["node"]);
    const valLock = lockNode("sys.lock.kitty.ext", KITTY, ["values"]);
    const tag = node("sys.tag.kitty.expense", "expense", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
      [SYSTEM_IDS.locksTaggedField]: [{ t: "ref", v: tagLock.id }],
    });
    const subtag = node("sys.tag.kitty.sub", "sub", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
      [SYSTEM_IDS.extendsField]: [{ t: "ref", v: tag.id }],
    });
    const field = node("sys.f.kitty.ext", "ext", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }],
      [SYSTEM_IDS.locksValuesField]: [{ t: "ref", v: valLock.id }],
    });
    const kittyOn = node(KITTY, "Kitty");
    const kittyOff = node(KITTY, "Kitty", {
      [SYSTEM_IDS.extensionEnabledField]: [{ t: "bool", v: false }],
    });
    const nodeOf = graph(kittyOn, tagLock, valLock, tag, subtag, field);

    // Non-holder deleting tag or field carrier is refused.
    expect(lockTxRefusal({ upserts: [], removes: [tag.id] }, nodeOf, AS_OTHER)).toMatchObject({
      rule: "kept",
      id: tag.id,
      part: "lock",
      field: SYSTEM_IDS.locksTaggedField,
    });
    expect(lockTxRefusal({ upserts: [], removes: [field.id] }, nodeOf, PERSON)).toMatchObject({
      rule: "kept",
      id: field.id,
      part: "lock",
      field: SYSTEM_IDS.locksValuesField,
    });
    // Non-holder stripping extends edge to a locked ancestor tag is refused.
    expect(
      lockTxRefusal(
        {
          upserts: [
            { ...subtag, props: { [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }] } },
          ],
          removes: [],
        },
        nodeOf,
        AS_OTHER,
      ),
    ).toMatchObject({
      rule: "kept",
      id: subtag.id,
      part: "lock",
      field: SYSTEM_IDS.extendsField,
    });
    // Holder succeeds on all three.
    expect(
      lockTxRefusal({ upserts: [], removes: [tag.id, field.id] }, nodeOf, AS_KITTY),
    ).toBeNull();
    // Switching holder off releases carrier delete protection for the owner escape hatch.
    const nodeOfOff = graph(kittyOff, tagLock, valLock, tag, subtag, field);
    expect(
      lockTxRefusal({ upserts: [], removes: [tag.id, field.id] }, nodeOfOff, PERSON),
    ).toBeNull();
  });

  test("deleting an intermediate tag does not release an inherited lock", () => {
    const kitty = node(KITTY, "Kitty");
    const tagLock = lockNode("sys.lock.kitty.expense", KITTY, ["node"]);
    const rootTag = node("sys.tag.kitty.expense", "expense", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
      [SYSTEM_IDS.locksTaggedField]: [{ t: "ref", v: tagLock.id }],
    });
    const midTag = node("tag.mid", "Mid expense", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
      [SYSTEM_IDS.extendsField]: [{ t: "ref", v: rootTag.id }],
    });
    const leafTag = node("tag.leaf", "Leaf expense", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
      [SYSTEM_IDS.extendsField]: [{ t: "ref", v: midTag.id }],
    });
    const record = node("exp.1", "Taxi", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: leafTag.id }],
    });
    const nodeOf = graph(kitty, tagLock, rootTag, midTag, leafTag, record);

    expect(lockTxRefusal({ upserts: [], removes: [midTag.id] }, nodeOf, PERSON)).toMatchObject({
      rule: "kept",
      id: midTag.id,
      part: "lock",
      field: SYSTEM_IDS.locksTaggedField,
      holder: KITTY,
    });
    expect(lockTxRefusal({ upserts: [], removes: [leafTag.id] }, nodeOf, PERSON)).toMatchObject({
      rule: "kept",
      id: leafTag.id,
      part: "lock",
      field: SYSTEM_IDS.locksTaggedField,
      holder: KITTY,
    });
    expect(lockTxRefusal({ upserts: [], removes: [midTag.id] }, nodeOf, AS_KITTY)).toBeNull();
  });

  test("a template or inheritance change is checked against the resulting graph", () => {
    const kitty = node(KITTY, "Kitty");
    const fAmount = node("sys.f.kitty.amount", "amount", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }],
    });
    const fNote = node("sys.f.kitty.note", "note", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }],
    });
    const fExtra = node("f.extra", "extra", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }],
    });
    const tagLock = lockNode("sys.lock.kitty.expense", KITTY, ["node", "fields"]);
    const expenseTag = node("sys.tag.kitty.expense", "expense", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
      [SYSTEM_IDS.fieldsField]: [
        { t: "ref", v: fAmount.id },
        { t: "ref", v: fNote.id },
      ],
      [SYSTEM_IDS.locksTaggedField]: [{ t: "ref", v: tagLock.id }],
    });
    const subTag = node("tag.sub", "Sub expense", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
      [SYSTEM_IDS.extendsField]: [{ t: "ref", v: expenseTag.id }],
      [SYSTEM_IDS.fieldsField]: [{ t: "ref", v: fExtra.id }],
    });
    const openTag = node("tag.open", "Open tag", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
    });
    const openRecord = node("rec.open", "Open item", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: openTag.id }],
    });
    const parent = node("parent", "Parent", {}, [openRecord.id]);
    const nodeOf = graph(
      kitty,
      fAmount,
      fNote,
      fExtra,
      tagLock,
      expenseTag,
      subTag,
      openTag,
      openRecord,
      parent,
    );

    // 1. Removing a field from a fields-locked tag's template (direct or inherited) is refused.
    expect(
      lockTxRefusal(
        {
          upserts: [
            {
              ...expenseTag,
              props: { ...expenseTag.props, [SYSTEM_IDS.fieldsField]: [{ t: "ref", v: fNote.id }] },
            },
          ],
          removes: [],
        },
        nodeOf,
        PERSON,
      ),
    ).toMatchObject({ rule: "kept", id: expenseTag.id, part: "fields", field: fAmount.id });
    expect(
      lockTxRefusal(
        {
          upserts: [{ ...subTag, props: { ...subTag.props, [SYSTEM_IDS.fieldsField]: [] } }],
          removes: [],
        },
        nodeOf,
        PERSON,
      ),
    ).toMatchObject({ rule: "kept", id: subTag.id, part: "fields", field: fExtra.id });

    // Additive schema: adding a field to a locked tag's template stays allowed.
    expect(
      lockTxRefusal(
        {
          upserts: [
            {
              ...expenseTag,
              props: {
                ...expenseTag.props,
                [SYSTEM_IDS.fieldsField]: [
                  { t: "ref", v: fAmount.id },
                  { t: "ref", v: fNote.id },
                  { t: "ref", v: fExtra.id },
                ],
              },
            },
          ],
          removes: [],
        },
        nodeOf,
        PERSON,
      ),
    ).toBeNull();

    // 2. Batch making openTag extend expenseTag and editing/moving openRecord is checked against the resulting graph.
    const extendedOpen: KbNode = {
      ...openTag,
      props: { ...openTag.props, [SYSTEM_IDS.extendsField]: [{ t: "ref", v: expenseTag.id }] },
    };
    expect(
      lockTxRefusal(
        { upserts: [extendedOpen, { ...openRecord, text: "Edited in batch" }], removes: [] },
        nodeOf,
        PERSON,
      ),
    ).toMatchObject({ rule: "kept", id: openRecord.id, part: "text", holder: KITTY });
    expect(
      lockTxRefusal(
        { upserts: [extendedOpen, { ...parent, children: [] }], removes: [] },
        nodeOf,
        PERSON,
      ),
    ).toMatchObject({ rule: "kept", id: openRecord.id, part: "place", holder: KITTY });

    // 3. Batch creating a new subtag extending expenseTag and creating a record of it is refused.
    const newSub = node("tag.newsub", "New sub", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
      [SYSTEM_IDS.extendsField]: [{ t: "ref", v: expenseTag.id }],
    });
    const newRec = node("rec.new", "New record", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: newSub.id }],
    });
    expect(lockTxRefusal({ upserts: [newSub, newRec], removes: [] }, nodeOf, PERSON)).toMatchObject(
      { rule: "kept", id: newRec.id, part: "tags", holder: KITTY },
    );
  });

  test("adding a template slot and editing an instance title in one batch is allowed", () => {
    const fieldsLock = lockNode("sys.lock.kitty.shape", KITTY, ["fields"]);
    const fAmount = node("f.amount", "Amount");
    const fNotes = node("f.notes", "Notes");
    const fExtra = node("f.extra", "Extra");
    const tag = node("tag.item", "Item", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
      [SYSTEM_IDS.fieldsField]: [{ t: "ref", v: fAmount.id }],
      [SYSTEM_IDS.locksTaggedField]: [{ t: "ref", v: fieldsLock.id }],
    });
    const item = node("n.item", "Original title", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: tag.id }],
      [fAmount.id]: [{ t: "num", v: 10 }],
    });
    const nodeOf = graph(node(KITTY, "Kitty"), fieldsLock, fAmount, fNotes, fExtra, tag, item);

    const grownTag: KbNode = {
      ...tag,
      props: {
        ...tag.props,
        [SYSTEM_IDS.fieldsField]: [
          { t: "ref", v: fAmount.id },
          { t: "ref", v: fNotes.id },
        ],
      },
    };

    // Adding a template slot and renaming an instance in one batch passes.
    expect(
      lockTxRefusal(
        { upserts: [grownTag, { ...item, text: "Renamed title" }], removes: [] },
        nodeOf,
        PERSON,
      ),
    ).toBeNull();

    // Filling the newly added template slot in the same batch also passes.
    expect(
      lockTxRefusal(
        {
          upserts: [
            grownTag,
            {
              ...item,
              text: "Renamed title",
              props: { ...item.props, [fNotes.id]: [{ t: "str", v: "memo" }] },
            },
          ],
          removes: [],
        },
        nodeOf,
        PERSON,
      ),
    ).toBeNull();

    // Adding an untemplated field on the instance in the same batch is still refused.
    expect(
      lockTxRefusal(
        {
          upserts: [
            grownTag,
            {
              ...item,
              props: { ...item.props, [fExtra.id]: [{ t: "str", v: "sneaky" }] },
            },
          ],
          removes: [],
        },
        nodeOf,
        PERSON,
      ),
    ).toMatchObject({ rule: "kept", id: item.id, part: "fields", field: fExtra.id });

    // Tightening a lock node's own policy in the same batch is evaluated on both sides.
    const widenedLock = lockNode(fieldsLock.id, KITTY, ["fields", "node"]);
    expect(
      lockTxRefusal(
        { upserts: [widenedLock, { ...item, text: "Renamed while tightening" }], removes: [] },
        nodeOf,
        PERSON,
      ),
    ).toMatchObject({ rule: "kept", id: item.id, part: "text", holder: KITTY });
  });

  test("moving a node-locked child under an unlocked parent is refused when its own rank is rewritten", () => {
    const lock = lockNode("sys.lock.kitty.child", KITTY, ["node"]);
    const locked = {
      ...node("c.l", "Locked", { [SYSTEM_IDS.locksField]: [{ t: "ref", v: lock.id }] }),
      order: "b",
    };
    const unlocked = { ...node("c.u", "Unlocked"), order: "c" };
    const parent = node("p.u", "Parent", {}, [locked.id, unlocked.id]);
    const stored = StoreState.of([node(KITTY, "Kitty"), lock, parent, locked, unlocked]);
    const nodeOf = (id: string) => stored.get(id);

    expect(
      lockTxRefusal(
        {
          upserts: [
            { ...parent, children: [unlocked.id, locked.id] },
            { ...locked, order: "d" },
          ],
          removes: [],
        },
        nodeOf,
        PERSON,
        stored,
      ),
    ).toMatchObject({ rule: "kept", id: locked.id, part: "place", holder: KITTY });
  });
});

describe("lockTxRefusal — removals of any protected part and Trash provenance", () => {
  test("a removal is refused when an unheld lock protects any part, or a held value", () => {
    const childrenLock = lockNode("sys.lock.kitty.children", KITTY, ["children"]);
    const fieldsLock = lockNode("sys.lock.kitty.fields", KITTY, ["fields"]);
    const valuesLock = lockNode("sys.lock.kitty.values", KITTY, ["values"], {
      fields: ["f.amount"],
    });
    const fieldLock = lockNode("sys.lock.kitty.field", KITTY, ["values"]);
    const fieldDef = node("f.tracked", "tracked", {
      [SYSTEM_IDS.typeField]: [refValue(SYSTEM_IDS.field)],
      [SYSTEM_IDS.locksValuesField]: [refValue(fieldLock.id)],
    });
    const childNode = node(
      "n.child",
      "Children locked",
      { [SYSTEM_IDS.locksField]: [refValue(childrenLock.id)] },
      ["n.kid"],
    );
    const fieldsNode = node("n.fields", "Fields locked", {
      [SYSTEM_IDS.locksField]: [refValue(fieldsLock.id)],
      "f.aspect": [strValue("kept")],
    });
    const valuesNode = node("n.values", "Values locked", {
      [SYSTEM_IDS.locksField]: [refValue(valuesLock.id)],
      "f.amount": [{ t: "num", v: 1 }],
    });
    const trackedNode = node("n.tracked", "Tracked", { "f.tracked": [strValue("value")] });
    const untrackedNode = node("n.untracked", "Untracked", { "f.other": [strValue("other")] });
    const nodeOf = graph(
      node(KITTY, "Kitty"),
      childrenLock,
      fieldsLock,
      valuesLock,
      fieldLock,
      fieldDef,
      childNode,
      node("n.kid"),
      fieldsNode,
      valuesNode,
      trackedNode,
      untrackedNode,
    );

    expect(lockTxRefusal({ upserts: [], removes: [childNode.id] }, nodeOf, PERSON)).toMatchObject({
      rule: "kept",
      id: childNode.id,
      part: "children",
    });
    expect(lockTxRefusal({ upserts: [], removes: [fieldsNode.id] }, nodeOf, PERSON)).toMatchObject({
      rule: "kept",
      id: fieldsNode.id,
      part: "fields",
    });
    expect(lockTxRefusal({ upserts: [], removes: [valuesNode.id] }, nodeOf, PERSON)).toMatchObject({
      rule: "kept",
      id: valuesNode.id,
      part: "value",
      field: "f.amount",
    });
    expect(lockTxRefusal({ upserts: [], removes: [trackedNode.id] }, nodeOf, PERSON)).toMatchObject(
      { rule: "kept", id: trackedNode.id, part: "value", field: "f.tracked" },
    );
    // A field-level value lock on a field the node does not carry blocks nothing.
    expect(lockTxRefusal({ upserts: [], removes: [untrackedNode.id] }, nodeOf, PERSON)).toBeNull();
    // The holder may remove every aspect.
    for (const id of [childNode.id, fieldsNode.id, valuesNode.id, trackedNode.id]) {
      expect(lockTxRefusal({ upserts: [], removes: [id] }, nodeOf, AS_KITTY)).toBeNull();
    }
  });

  test("caller-changing Trash provenance is judged, while commit adding or clearing it is free", () => {
    const valuesLock = lockNode("sys.lock.kitty.values", KITTY, ["values"]);
    const trashed = node("n.trashed", "Trashed", {
      [SYSTEM_IDS.locksField]: [refValue(valuesLock.id)],
      "f.value": [strValue("held")],
      [SYSTEM_IDS.trashAtField]: [strValue("2026-01-01")],
      [SYSTEM_IDS.trashFromField]: [refValue("p")],
      [SYSTEM_IDS.trashRankField]: [strValue("a")],
    });
    const plain = node("n.plain", "Plain", {
      [SYSTEM_IDS.locksField]: [refValue(valuesLock.id)],
      "f.value": [strValue("held")],
    });
    const parent = node("p", "Parent");
    const nodeOf = graph(node(KITTY, "Kitty"), valuesLock, trashed, parent);
    const nodeOfPlain = graph(node(KITTY, "Kitty"), valuesLock, plain);

    const edited = {
      ...trashed,
      props: { ...trashed.props, [SYSTEM_IDS.trashAtField]: [strValue("2001-02-03")] },
    };
    expect(
      lockTxRefusal({ upserts: [edited], removes: [] }, nodeOf, PERSON, undefined, {
        upserts: [edited],
        deletes: [],
      }),
    ).toMatchObject({
      rule: "kept",
      id: trashed.id,
      part: "value",
      field: SYSTEM_IDS.trashAtField,
    });
    expect(
      lockTxRefusal({ upserts: [edited], removes: [] }, nodeOf, AS_KITTY, undefined, {
        upserts: [edited],
        deletes: [],
      }),
    ).toBeNull();

    // The commit adds provenance to a node the caller wrote without it.
    const added = {
      ...plain,
      props: { ...plain.props, [SYSTEM_IDS.trashAtField]: [strValue("2026-12-27")] },
    };
    expect(
      lockTxRefusal({ upserts: [added], removes: [] }, nodeOfPlain, PERSON, undefined, {
        upserts: [plain],
        deletes: [],
      }),
    ).toBeNull();

    // The commit clears provenance the caller left as it was.
    const cleared = {
      ...trashed,
      props: Object.fromEntries(
        Object.entries(trashed.props).filter(([field]) => !TRASH_FIELDS.includes(field)),
      ),
    };
    expect(
      lockTxRefusal({ upserts: [cleared], removes: [] }, nodeOf, PERSON, undefined, {
        upserts: [trashed],
        deletes: [],
      }),
    ).toBeNull();

    // The UI's value lookup says these fields are locked too, by a node lock or a field lock.
    expect(fieldValueLockOf(trashed, SYSTEM_IDS.trashAtField, nodeOf)).toMatchObject({
      id: valuesLock.id,
    });
    const trashFieldLock = lockNode("sys.lock.kitty.trashField", KITTY, ["values"]);
    const trashFieldDef = node(SYSTEM_IDS.trashAtField, "Trash since", {
      [SYSTEM_IDS.typeField]: [refValue(SYSTEM_IDS.field)],
      [SYSTEM_IDS.locksValuesField]: [refValue(trashFieldLock.id)],
    });
    const bare = node("n.bare", "Bare", { [SYSTEM_IDS.trashAtField]: [strValue("held")] });
    const fieldLockOf = graph(node(KITTY, "Kitty"), trashFieldLock, trashFieldDef, bare);
    expect(fieldValueLockOf(bare, SYSTEM_IDS.trashAtField, fieldLockOf)).toMatchObject({
      id: trashFieldLock.id,
    });
  });
});

describe("kept WriteRefusal wording and schema", () => {
  test("formats without force override and round-trips through writeRefusalOf", () => {
    const refusal = {
      rule: "kept" as const,
      id: "n.exp",
      lock: "sys.lock.kitty.expense",
      holder: KITTY,
      by: "Kitty",
      part: "text" as const,
      edit: "ext.kitty.edit",
    };
    expect(writeRefusalMessage(refusal)).toBe("n.exp: kept by Kitty — change it in Kitty");
    expect(writeRefusalMessage(refusal)).not.toContain("force");
    expect(writeRefusalOf(refusal)).toEqual(refusal);
  });
});

describe("lockTxRefusal — lookup budget per write", () => {
  test("a plain text edit makes at most 1 nodeOf read, and appending a child does not scan untouched siblings", () => {
    const siblings = Array.from({ length: 500 }, (_, i) => node(`n.c.${i}`, `Child ${i}`));
    const parent = node(
      "n.parent",
      "Parent",
      {},
      siblings.map((s) => s.id),
    );
    const plain = node("n.plain", "Plain");
    const store = graph(parent, plain, ...siblings);

    let reads = 0;
    const counted = (id: string) => {
      reads += 1;
      return store(id);
    };

    expect(
      lockTxRefusal({ upserts: [{ ...plain, text: "Edited" }], removes: [] }, counted, PERSON),
    ).toBeNull();
    expect(reads).toBeLessThanOrEqual(1);

    reads = 0;
    const appended = node("n.c.500", "New child");
    expect(
      lockTxRefusal(
        {
          upserts: [appended, { ...parent, children: [...parent.children, appended.id] }],
          removes: [],
        },
        counted,
        PERSON,
      ),
    ).toBeNull();
    expect(reads).toBeLessThanOrEqual(2);
  });
});
