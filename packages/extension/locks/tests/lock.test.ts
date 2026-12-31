import {
  SYSTEM_IDS,
  TRASH_FIELDS,
  StoreState,
  extensionNodeId,
  writeRefusalOf,
  type KbNode,
  type NodeId,
  type PropValue,
} from "@kb/model";
import { convertLegacyLocks } from "../src/lock-legacy.ts";
import { declaredLocksOf, placedLocksOf } from "../src/lock-record.ts";
import {
  fieldValueLockOf,
  lockHolderLabel,
  lockTxRefusal,
  locksOn,
  nodeLockOf,
} from "../src/lock.ts";
import { lockMessage as writeRefusalMessage } from "../src/message.ts";
import type { LockDeclaration, LockPart } from "@kb/contracts";
import { LOCK_IDS } from "../src/ids.ts";
import { describe, expect, test } from "bun:test";

const AT = "2026-01-01T00:00:00.000Z";
const KITTY = extensionNodeId("kitty");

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

const entry = (
  holder: string,
  parts: readonly LockPart[],
  fields: readonly NodeId[] = [],
  edit?: string,
): PropValue[] => [
  {
    t: "str",
    v: JSON.stringify({
      holder,
      parts,
      ...(fields.length === 0 ? {} : { fields }),
      ...(edit === undefined ? {} : { edit }),
    }),
  },
];

const declaration = (decl: LockDeclaration): PropValue[] => [{ t: "str", v: JSON.stringify(decl) }];

const extension = (id: NodeId, decl?: LockDeclaration): KbNode =>
  node(
    id,
    id === KITTY ? "Kitty" : id,
    decl === undefined ? {} : { [LOCK_IDS.extensionLocksField]: declaration(decl) },
  );

const extensionsRoot = (...children: NodeId[]): KbNode =>
  node(SYSTEM_IDS.extensionsRoot, "Extensions", {}, children);

function graph(...nodes: KbNode[]): (id: NodeId) => KbNode | undefined {
  const map = new Map(nodes.map((item) => [item.id, item] as const));
  return (id) => map.get(id);
}

const stateOf = (...nodes: KbNode[]): StoreState => StoreState.of(nodes);
const PERSON = () => false;
const AS_KITTY = (holder: string) => holder === KITTY;

describe("the lock evaluator", () => {
  const tag = node("sys.tag.kitty.expense", "expense", {
    [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
  });
  const subTag = node("sys.tag.kitty.travel", "travel", {
    [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
    [SYSTEM_IDS.extendsField]: [{ t: "ref", v: tag.id }],
  });
  const amountField = node("sys.f.kitty.amount", "amount", {
    [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }],
  });
  const extIdField = node("sys.f.kitty.externalId", "externalId", {
    [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }],
  });
  const kitty = extension(KITTY, {
    tags: {
      [tag.id]: {
        parts: ["node", "fields", "values"],
        fields: [amountField.id],
        edit: "edit",
      },
    },
    fields: { [extIdField.id]: { edit: "saveExternal" } },
  });
  const item = node("n.1", "Lunch", {
    [SYSTEM_IDS.typeField]: [{ t: "ref", v: subTag.id }],
    [LOCK_IDS.lockField]: entry(KITTY, ["children"]),
    [amountField.id]: [{ t: "num", v: 10 }],
    [extIdField.id]: [{ t: "str", v: "gcal-1" }],
  });
  const nodeOf = graph(extensionsRoot(KITTY), kitty, tag, subTag, amountField, extIdField, item);

  test("one answer per node: placed, inherited declared tag, and declared field rules", () => {
    const rules = locksOn(item, nodeOf);
    expect(rules).toHaveLength(3);
    expect(rules[0]).toMatchObject({
      holder: KITTY,
      parts: ["children"],
      source: "placed",
    });
    expect(rules[1]).toMatchObject({
      holder: KITTY,
      parts: ["node", "fields", "values"],
      fields: [amountField.id],
      source: "tag",
      target: tag.id,
      edit: "ext.kitty.edit",
    });
    expect(rules[2]).toMatchObject({
      holder: KITTY,
      parts: ["values"],
      fields: [extIdField.id],
      source: "field",
      target: extIdField.id,
      edit: "ext.kitty.saveExternal",
    });
    expect(nodeLockOf(item, nodeOf, "node")?.holder).toBe(KITTY);
    expect(nodeLockOf(item, nodeOf, "node", AS_KITTY)).toBeNull();
    expect(fieldValueLockOf(item, amountField.id, nodeOf)?.source).toBe("tag");
    expect(fieldValueLockOf(item, extIdField.id, nodeOf)?.source).toBe("field");
    expect(lockHolderLabel(KITTY, nodeOf)).toBe("Kitty");
    expect(lockHolderLabel("people", nodeOf)).toBe("people");
  });

  test("a switched-off extension keeps its locks until explicitly released", () => {
    const off = node(KITTY, "Kitty", {
      [LOCK_IDS.extensionLocksField]: declaration({
        tags: { [tag.id]: { parts: ["node"] } },
      }),
      [SYSTEM_IDS.extensionEnabledField]: [{ t: "bool", v: false }],
    });
    const tagged = node("n.1", "Lunch", { [SYSTEM_IDS.typeField]: [{ t: "ref", v: tag.id }] });
    const nodes = [extensionsRoot(KITTY), off, tag, tagged] as const;
    expect(locksOn(tagged, graph(...nodes))).toHaveLength(1);
    const before = stateOf(...nodes);
    expect(
      lockTxRefusal(
        { upserts: [{ ...tagged, text: "Dinner" }], removes: [] },
        graph(...nodes),
        PERSON,
        before,
      ),
    ).toMatchObject({ rule: "kept", id: "n.1", holder: KITTY, holderState: "off" });

    const released = {
      ...off,
      props: {
        ...off.props,
        [LOCK_IDS.extensionLockReleaseField]: [
          { t: "str" as const, v: JSON.stringify({ at: AT, count: 1 }) },
        ],
      },
    };
    const afterRelease = [extensionsRoot(KITTY), released, tag, tagged] as const;
    expect(locksOn(tagged, graph(...afterRelease))).toEqual([]);
    expect(
      lockTxRefusal(
        { upserts: [{ ...tagged, text: "Dinner" }], removes: [] },
        graph(...afterRelease),
        PERSON,
        stateOf(...afterRelease),
      ),
    ).toBeNull();
  });
});

describe("lockTxRefusal — the four parts", () => {
  const tag = node("sys.tag.kitty.expense", "expense", {
    [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
    [SYSTEM_IDS.fieldsField]: [
      { t: "ref", v: "f.amount" },
      { t: "ref", v: "f.free" },
    ],
  });
  const field = node("f.amount", "amount", {
    [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }],
  });
  const extIdField = node("f.extId", "externalId", {
    [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }],
  });
  const kitty = extension(KITTY, {
    tags: { [tag.id]: { parts: ["node", "fields", "values"], fields: ["f.amount"], edit: "edit" } },
    fields: { [extIdField.id]: { edit: "saveExternal" } },
  });
  const expense = node(
    "n.exp",
    "Coffee",
    {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: tag.id }],
      "f.amount": [{ t: "num", v: 5 }],
    },
    ["n.note"],
    "a0",
  );
  const note = node("n.note", "My note", {}, [], "b0");
  const parent = node("n.parent", "Expenses", {}, ["n.exp", "n.exp2"]);
  const expense2 = node(
    "n.exp2",
    "Taxi",
    { [SYSTEM_IDS.typeField]: [{ t: "ref", v: tag.id }] },
    [],
    "a1",
  );
  const base = [
    extensionsRoot(KITTY),
    kitty,
    tag,
    field,
    extIdField,
    expense,
    expense2,
    note,
    parent,
  ];
  const nodeOf = graph(...base);
  const stored = stateOf(...base);

  test("node: text, tags, place and deletion are refused, holder allowed", () => {
    expect(
      lockTxRefusal(
        { upserts: [{ ...expense, text: "Tea" }], removes: [] },
        nodeOf,
        PERSON,
        stored,
      ),
    ).toMatchObject({
      rule: "kept",
      id: "n.exp",
      holder: KITTY,
      part: "text",
      edit: "ext.kitty.edit",
    });
    expect(
      lockTxRefusal({ upserts: [{ ...expense, props: {} }], removes: [] }, nodeOf, PERSON, stored),
    ).toMatchObject({ rule: "kept", id: "n.exp", part: "tags" });
    expect(
      lockTxRefusal(
        { upserts: [{ ...parent, children: ["n.exp2"] }], removes: ["n.exp"] },
        nodeOf,
        PERSON,
        stored,
      ),
    ).toMatchObject({ rule: "kept", id: "n.exp", part: "delete" });
    expect(
      lockTxRefusal(
        { upserts: [{ ...parent, children: ["n.exp2", "n.exp"] }], removes: [] },
        nodeOf,
        PERSON,
        stored,
      ),
    ).toMatchObject({ rule: "kept", id: "n.exp", part: "place" });
    // Deleting a node protected only by values (like the declared field lock)
    // is refused too: deletion destroys the protected part.
    const plain = node("n.plain", "Plain", { "f.extId": [{ t: "str", v: "x" }] });
    const fieldLock = extension(KITTY, { fields: { "f.extId": {} } });
    const fieldNodes = [extensionsRoot(KITTY), fieldLock, plain];
    expect(
      lockTxRefusal(
        { upserts: [], removes: ["n.plain"] },
        graph(...fieldNodes),
        PERSON,
        stateOf(...fieldNodes),
      ),
    ).toMatchObject({ rule: "kept", id: "n.plain", part: "value", field: "f.extId" });
    expect(
      lockTxRefusal(
        { upserts: [{ ...expense, text: "Tea" }], removes: [] },
        nodeOf,
        AS_KITTY,
        stored,
      ),
    ).toBeNull();
    expect(
      lockTxRefusal(
        { upserts: [{ ...parent, children: ["n.exp2"] }], removes: ["n.exp"] },
        nodeOf,
        AS_KITTY,
        stored,
      ),
    ).toBeNull();
  });

  test("children aspect refuses any children list change on the locked node", () => {
    const folder = node(
      "n.folder",
      "Folder",
      { [LOCK_IDS.lockField]: entry(KITTY, ["children"]) },
      ["n.a"],
    );
    const nodes = [extensionsRoot(KITTY), kitty, folder, node("n.a", "a")];
    expect(
      lockTxRefusal(
        { upserts: [{ ...folder, children: ["n.a", "n.b"] }, node("n.b")], removes: [] },
        graph(...nodes),
        PERSON,
        stateOf(...nodes),
      ),
    ).toMatchObject({ rule: "kept", id: "n.folder", part: "children" });
    expect(
      lockTxRefusal(
        { upserts: [{ ...folder, text: "Renamed" }], removes: [] },
        graph(...nodes),
        PERSON,
        stateOf(...nodes),
      ),
    ).toBeNull();
  });

  test("fields aspect keeps the carried set while templated slots fill or clear", () => {
    const plainItem = node("n.item", "Item", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: tag.id }],
      "f.extra": [{ t: "str", v: "kept" }],
    });
    const nodes = [extensionsRoot(KITTY), kitty, tag, field, extIdField, plainItem];
    // Filling a templated slot is a value change, not a field-set change.
    expect(
      lockTxRefusal(
        {
          upserts: [
            { ...plainItem, props: { ...plainItem.props, "f.free": [{ t: "str", v: "12" }] } },
          ],
          removes: [],
        },
        graph(...nodes),
        PERSON,
        stateOf(...nodes),
      ),
    ).toBeNull();
    expect(
      lockTxRefusal(
        {
          upserts: [
            { ...plainItem, props: { ...plainItem.props, "f.other": [{ t: "str", v: "hi" }] } },
          ],
          removes: [],
        },
        graph(...nodes),
        PERSON,
        stateOf(...nodes),
      ),
    ).toMatchObject({ rule: "kept", id: "n.item", part: "fields", field: "f.other" });
    expect(
      lockTxRefusal(
        {
          upserts: [
            {
              ...plainItem,
              props: { [SYSTEM_IDS.typeField]: [{ t: "ref", v: tag.id }] },
            },
          ],
          removes: [],
        },
        graph(...nodes),
        PERSON,
        stateOf(...nodes),
      ),
    ).toMatchObject({ rule: "kept", id: "n.item", part: "fields", field: "f.extra" });
  });

  test("values aspect locks scoped node/tag values and declared field values everywhere", () => {
    const scoped = node("n.scoped", "Scoped", {
      [LOCK_IDS.lockField]: entry(KITTY, ["values"], ["f.amount"]),
      "f.amount": [{ t: "num", v: 10 }],
      "f.note": [{ t: "str", v: "ok" }],
    });
    const plain = node("n.plain", "Plain");
    const nodes = [extensionsRoot(KITTY), kitty, tag, field, extIdField, scoped, plain];
    expect(
      lockTxRefusal(
        {
          upserts: [{ ...scoped, props: { ...scoped.props, "f.amount": [{ t: "num", v: 99 }] } }],
          removes: [],
        },
        graph(...nodes),
        PERSON,
        stateOf(...nodes),
      ),
    ).toMatchObject({ rule: "kept", id: "n.scoped", part: "value", field: "f.amount" });
    expect(
      lockTxRefusal(
        {
          upserts: [
            { ...scoped, props: { ...scoped.props, "f.note": [{ t: "str", v: "changed" }] } },
          ],
          removes: [],
        },
        graph(...nodes),
        PERSON,
        stateOf(...nodes),
      ),
    ).toBeNull();
    expect(
      lockTxRefusal(
        {
          upserts: [{ ...plain, props: { [extIdField.id]: [{ t: "str", v: "gcal-1" }] } }],
          removes: [],
        },
        graph(...nodes),
        PERSON,
        stateOf(...nodes),
      ),
    ).toMatchObject({ rule: "kept", id: "n.plain", part: "value", field: extIdField.id });
    expect(
      lockTxRefusal(
        {
          upserts: [{ ...plain, props: { [extIdField.id]: [{ t: "str", v: "gcal-1" }] } }],
          removes: [],
        },
        graph(...nodes),
        AS_KITTY,
        stateOf(...nodes),
      ),
    ).toBeNull();
  });

  test("a person's lock stops the person too; only a person releases it", () => {
    const mine = node("n.mine", "Mine", {
      [LOCK_IDS.lockField]: entry("people", ["node", "fields", "values"]),
      "f.x": [{ t: "str", v: "a" }],
    });
    const nodes = [mine];
    expect(
      lockTxRefusal(
        { upserts: [{ ...mine, text: "Tampered" }], removes: [] },
        graph(...nodes),
        PERSON,
        stateOf(...nodes),
      ),
    ).toMatchObject({ rule: "kept", holder: "people", part: "text" });
    const refusal = lockTxRefusal(
      { upserts: [{ ...mine, text: "Tampered" }], removes: [] },
      graph(...nodes),
      PERSON,
      stateOf(...nodes),
    );
    expect(refusal).not.toBeNull();
    if (refusal === null) throw new Error("expected a refusal");
    expect(writeRefusalMessage(refusal)).toContain("unlock");
    expect(writeRefusalOf(refusal)).toMatchObject({ rule: "kept", holder: "people" });
  });
});

describe("schema changes through graph dependencies", () => {
  test("shrinking an unlocked tag's template is refused when a fields-locked subtag's node loses a field", () => {
    const a = node("sys.tag.kitty.a", "a", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
      [SYSTEM_IDS.fieldsField]: [
        { t: "ref", v: "f.one" },
        { t: "ref", v: "f.two" },
      ],
    });
    const b = node("sys.tag.kitty.b", "b", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
      [SYSTEM_IDS.extendsField]: [{ t: "ref", v: a.id }],
    });
    const kitty = extension(KITTY, { tags: { [b.id]: { parts: ["fields"] } } });
    const item = node("n.b", "Item", { [SYSTEM_IDS.typeField]: [{ t: "ref", v: b.id }] });
    const nodes = [extensionsRoot(KITTY), kitty, a, b, item];
    const shrunkA: KbNode = {
      ...a,
      props: { ...a.props, [SYSTEM_IDS.fieldsField]: [{ t: "ref", v: "f.one" }] },
    };
    expect(
      lockTxRefusal(
        { upserts: [shrunkA], removes: [] },
        graph(...nodes),
        PERSON,
        stateOf(...nodes),
      ),
    ).toMatchObject({ rule: "kept", id: "n.b", part: "fields", field: "f.two" });
    // Adding a slot to the template stays allowed (additive schema).
    const grownA: KbNode = {
      ...a,
      props: {
        ...a.props,
        [SYSTEM_IDS.fieldsField]: [
          { t: "ref", v: "f.one" },
          { t: "ref", v: "f.two" },
          { t: "ref", v: "f.three" },
        ],
      },
    };
    expect(
      lockTxRefusal({ upserts: [grownA], removes: [] }, graph(...nodes), PERSON, stateOf(...nodes)),
    ).toBeNull();
    // Dropping the extends edge would strip the declared lock from nodes of b.
    const detachedB: KbNode = {
      ...b,
      props: { [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }] },
    };
    const lockedB = node("sys.tag.kitty.a", "a", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
      [SYSTEM_IDS.fieldsField]: [{ t: "ref", v: "f.one" }],
    });
    const lockedKitty = extension(KITTY, { tags: { [lockedB.id]: { parts: ["node"] } } });
    const chainNodes = [extensionsRoot(KITTY), lockedKitty, lockedB, b, item];
    expect(
      lockTxRefusal(
        { upserts: [detachedB], removes: [] },
        graph(...chainNodes),
        PERSON,
        stateOf(...chainNodes),
      ),
    ).toMatchObject({ rule: "kept", part: "lock", field: SYSTEM_IDS.extendsField });
  });
});

const ref = (v: string): PropValue => ({ t: "ref", v });
const str = (v: string): PropValue => ({ t: "str", v });

describe("removals of any protected part and Trash provenance", () => {
  test("a removal is refused when an unheld lock protects any part, or a held value", () => {
    const childrenNode = node(
      "n.child",
      "Children locked",
      { [LOCK_IDS.lockField]: entry(KITTY, ["children"]) },
      ["n.kid"],
    );
    const fieldsNode = node("n.fields", "Fields locked", {
      [LOCK_IDS.lockField]: entry(KITTY, ["fields"]),
      "f.aspect": [str("kept")],
    });
    const valuesNode = node("n.values", "Values locked", {
      [LOCK_IDS.lockField]: entry(KITTY, ["values"], ["f.amount"]),
      "f.amount": [{ t: "num", v: 1 }],
    });
    const trackedNode = node("n.tracked", "Tracked", { "f.tracked": [str("value")] });
    const untrackedNode = node("n.untracked", "Untracked", { "f.other": [str("other")] });
    const fieldLock = extension(KITTY, { fields: { "f.tracked": {} } });
    const nodes = [
      extensionsRoot(KITTY),
      fieldLock,
      childrenNode,
      node("n.kid"),
      fieldsNode,
      valuesNode,
      trackedNode,
      untrackedNode,
    ];
    const nodeOf = graph(...nodes);
    const stored = stateOf(...nodes);

    expect(
      lockTxRefusal({ upserts: [], removes: [childrenNode.id] }, nodeOf, PERSON, stored),
    ).toMatchObject({ rule: "kept", id: childrenNode.id, part: "children" });
    expect(
      lockTxRefusal({ upserts: [], removes: [fieldsNode.id] }, nodeOf, PERSON, stored),
    ).toMatchObject({ rule: "kept", id: fieldsNode.id, part: "fields" });
    expect(
      lockTxRefusal({ upserts: [], removes: [valuesNode.id] }, nodeOf, PERSON, stored),
    ).toMatchObject({ rule: "kept", id: valuesNode.id, part: "value", field: "f.amount" });
    expect(
      lockTxRefusal({ upserts: [], removes: [trackedNode.id] }, nodeOf, PERSON, stored),
    ).toMatchObject({ rule: "kept", id: trackedNode.id, part: "value", field: "f.tracked" });
    // A field-level value lock on a field the node does not carry blocks nothing.
    expect(
      lockTxRefusal({ upserts: [], removes: [untrackedNode.id] }, nodeOf, PERSON, stored),
    ).toBeNull();
    // The holder may remove every part.
    for (const id of [childrenNode.id, fieldsNode.id, valuesNode.id, trackedNode.id]) {
      expect(lockTxRefusal({ upserts: [], removes: [id] }, nodeOf, AS_KITTY, stored)).toBeNull();
    }
  });

  test("caller-changing Trash provenance is judged, while commit adding or clearing it is free", () => {
    const ext = extension(KITTY, { fields: { "f.value": {} } });
    const trashed = node("n.trashed", "Trashed", {
      [LOCK_IDS.lockField]: entry(KITTY, ["values"]),
      "f.value": [str("held")],
      [SYSTEM_IDS.trashAtField]: [str("2026-01-01")],
      [SYSTEM_IDS.trashFromField]: [ref("p")],
      [SYSTEM_IDS.trashRankField]: [str("a")],
    });
    const plain = node("n.plain", "Plain", {
      [LOCK_IDS.lockField]: entry(KITTY, ["values"]),
      "f.value": [str("held")],
    });
    const parent = node("p", "Parent");
    const nodes = [extensionsRoot(KITTY), ext, trashed, parent];
    const nodeOf = graph(...nodes);
    const nodeOfPlain = graph(extensionsRoot(KITTY), ext, plain);

    const edited = {
      ...trashed,
      props: { ...trashed.props, [SYSTEM_IDS.trashAtField]: [str("2001-02-03")] },
    };
    expect(
      lockTxRefusal({ upserts: [edited], removes: [] }, nodeOf, PERSON, undefined, {
        authored: { upserts: [edited], deletes: [] },
      }),
    ).toMatchObject({
      rule: "kept",
      id: trashed.id,
      part: "value",
      field: SYSTEM_IDS.trashAtField,
    });
    expect(
      lockTxRefusal({ upserts: [edited], removes: [] }, nodeOf, AS_KITTY, undefined, {
        authored: { upserts: [edited], deletes: [] },
      }),
    ).toBeNull();

    // The commit adds provenance to a node the caller wrote without it.
    const added = {
      ...plain,
      props: { ...plain.props, [SYSTEM_IDS.trashAtField]: [str("2026-12-27")] },
    };
    expect(
      lockTxRefusal({ upserts: [added], removes: [] }, nodeOfPlain, PERSON, undefined, {
        authored: { upserts: [plain], deletes: [] },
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
      lockTxRefusal({ upserts: [cleared], removes: [] }, graph(...nodes), PERSON, undefined, {
        authored: { upserts: [trashed], deletes: [] },
      }),
    ).toBeNull();

    // The UI's value lookup says these fields are locked too, by a node lock or a field lock.
    expect(fieldValueLockOf(trashed, SYSTEM_IDS.trashAtField, nodeOf)).toMatchObject({
      holder: KITTY,
      source: "placed",
    });
    const trashFieldLock = extension(KITTY, { fields: { [SYSTEM_IDS.trashAtField]: {} } });
    const bare = node("n.bare", "Bare", { [SYSTEM_IDS.trashAtField]: [str("held")] });
    const fieldLockOf = graph(extensionsRoot(KITTY), trashFieldLock, bare);
    expect(fieldValueLockOf(bare, SYSTEM_IDS.trashAtField, fieldLockOf)).toMatchObject({
      holder: KITTY,
      source: "field",
      target: SYSTEM_IDS.trashAtField,
    });
  });
});

describe("kept WriteRefusal wording and schema", () => {
  test("formats without force override and round-trips through writeRefusalOf", () => {
    const refusal = {
      rule: "kept" as const,
      id: "n.exp",
      lock: LOCK_IDS.lockField,
      holder: KITTY,
      by: "Kitty",
      part: "text" as const,
      edit: "ext.kitty.edit",
    };
    expect(writeRefusalMessage(refusal)).toBe(
      "n.exp: text is locked by Kitty. Use ext.kitty.edit.",
    );
    expect(writeRefusalMessage(refusal)).not.toContain("force");
    expect(writeRefusalOf(refusal)).toEqual(refusal);
  });
});

describe("#311 store conversion", () => {
  const oldIds = {
    lock: "sys.lock.kitty.expense",
    tagLock: LOCK_IDS.lockTag,
    holder: LOCK_IDS.lockHolderField,
    keeps: LOCK_IDS.lockKeepsField,
    fields: LOCK_IDS.lockFieldsField,
    edit: LOCK_IDS.lockEditField,
    nodeAttach: LOCK_IDS.locksField,
    tagAttach: LOCK_IDS.locksTaggedField,
    fieldAttach: LOCK_IDS.locksValuesField,
  };
  const extensionNode = node(KITTY, "Kitty", {}, [oldIds.lock]);
  const oldLock = node(oldIds.lock, "Kitty: expense", {
    [SYSTEM_IDS.typeField]: [{ t: "ref", v: LOCK_IDS.lockTag }],
    [oldIds.holder]: [{ t: "ref", v: KITTY }],
    [oldIds.keeps]: [
      { t: "ref", v: "sys.lock.keeps.node" },
      { t: "ref", v: "sys.lock.keeps.values" },
    ],
    [oldIds.fields]: [{ t: "ref", v: "sys.f.kitty.amount" }],
    [oldIds.edit]: [{ t: "str", v: "ext.kitty.edit" }],
  });
  const tag = node("sys.tag.kitty.expense", "expense", {
    [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
    [oldIds.tagAttach]: [{ t: "ref", v: oldIds.lock }],
  });
  const field = node("sys.f.kitty.externalId", "external id", {
    [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }],
    [oldIds.fieldAttach]: [{ t: "ref", v: oldIds.lock }],
  });
  const placedOn = node("n.1", "Lunch", { [oldIds.nodeAttach]: [{ t: "ref", v: oldIds.lock }] });
  const legacy = [extensionsRoot(KITTY), extensionNode, oldLock, tag, field, placedOn];

  test("seeded lock nodes become one record on the extension node, placed refs become entries", () => {
    const converted = convertLegacyLocks(legacy, AT);
    const byId = new Map(converted.nodes.map((item) => [item.id, item] as const));
    expect(byId.has(oldIds.lock)).toBe(false);
    expect(byId.get(KITTY)?.children).toEqual([]);
    expect(byId.get(tag.id)?.props[oldIds.tagAttach]).toBeUndefined();
    expect(byId.get(field.id)?.props[oldIds.fieldAttach]).toBeUndefined();
    const decl = declaredLocksOf(byId.get(KITTY));
    expect(decl).toEqual({
      tags: {
        [tag.id]: { parts: ["node", "values"], fields: ["sys.f.kitty.amount"], edit: "edit" },
      },
      fields: { [field.id]: { edit: "edit" } },
    });
    expect(placedLocksOf(byId.get("n.1"))).toEqual([
      { holder: KITTY, parts: ["node", "values"], fields: ["sys.f.kitty.amount"], edit: "edit" },
    ]);
    // Opening twice changes nothing.
    expect(convertLegacyLocks(converted.nodes, AT).nodes).toEqual(converted.nodes);
    // The converted store protects as the evaluator reads it.
    const nodeOf = graph(...converted.nodes);
    const convertedNode = byId.get("n.1");
    if (convertedNode === undefined) throw new Error("expected converted node");
    expect(locksOn(convertedNode, nodeOf)[0]).toMatchObject({
      holder: KITTY,
      edit: "ext.kitty.edit",
    });
    expect(
      lockTxRefusal(
        { upserts: [{ ...placedOn, text: "Tampered" }], removes: [] },
        nodeOf,
        PERSON,
        StoreState.of(converted.nodes),
      ),
    ).toMatchObject({ rule: "kept", id: "n.1", part: "text" });
  });

  test("an extension node missing from the store is created to hold the declaration", () => {
    const legacyNoExt = [extensionsRoot(), oldLock, tag, field];
    const converted = convertLegacyLocks(legacyNoExt, AT);
    const byId = new Map(converted.nodes.map((item) => [item.id, item] as const));
    expect(byId.get(KITTY)?.props[LOCK_IDS.extensionLocksField]).toBeDefined();
    expect(byId.get(SYSTEM_IDS.extensionsRoot)?.children).toContain(KITTY);
  });
});
