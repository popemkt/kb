/**
 * PR 353 round 1 review findings, model level: removal reads both graphs and
 * counts a placed lock over an empty field; field-definition deletion and
 * retyping follow the nodes protected in that field; and legacy field
 * attachments convert by the scope they had.
 */
import {
  SYSTEM_IDS,
  StoreState,
  extensionNodeId,
  type KbNode,
  type NodeId,
  type PropValue,
} from "@kb/model";
import { convertLegacyLocks } from "../src/lock-legacy.ts";
import { declaredLocksOf, placedLocksOf } from "../src/lock-record.ts";
import { lockGestureRefusal, lockTxRefusal } from "../src/lock.ts";
import { lockMessage as writeRefusalMessage } from "../src/message.ts";
import type { LockPart } from "@kb/contracts";
import { LOCK_IDS } from "../src/ids.ts";
import { describe, expect, test } from "bun:test";

const AT = "2026-01-01T00:00:00.000Z";
const KITTY = extensionNodeId("kitty");
const PERSON = () => false;
const AS_KITTY = (holder: string) => holder === KITTY;

const node = (
  id: NodeId,
  text = id,
  props: Record<NodeId, PropValue[]> = {},
  children: NodeId[] = [],
): KbNode => ({ id, text, props, children, createdAt: AT, updatedAt: AT });

const lockField = (holder: string, parts: readonly LockPart[], fields: readonly NodeId[] = []) => ({
  [LOCK_IDS.lockField]: [
    {
      t: "str" as const,
      v: JSON.stringify({
        holder,
        parts,
        ...(fields.length === 0 ? {} : { fields }),
      }),
    },
  ],
});

const declaration = (value: unknown) => ({
  [LOCK_IDS.extensionLocksField]: [{ t: "str" as const, v: JSON.stringify(value) }],
});

const extensionsRoot = (...children: NodeId[]): KbNode =>
  node(SYSTEM_IDS.extensionsRoot, "Extensions", {}, children);

const graph = (...nodes: KbNode[]) => {
  const map = new Map(nodes.map((item) => [item.id, item] as const));
  return (id: NodeId) => map.get(id);
};
const stateOf = (...nodes: KbNode[]): StoreState => StoreState.of(nodes);

test("a detached extension with an unreadable release cannot be skipped", () => {
  const holder = node(KITTY, "Kitty", {
    [LOCK_IDS.extensionLockReleaseField]: [{ t: "str", v: "{}" }],
  });
  const note = node("free");
  const nodes = [holder, note];
  expect(
    lockTxRefusal(
      { upserts: [{ ...note, text: "Edited" }], removes: [] },
      graph(...nodes),
      AS_KITTY,
      stateOf(...nodes),
    ),
  ).toMatchObject({ id: KITTY, holderState: "unreadable" });
});

test("a parent-only edit keeps an unreadable lock in place among other locked children", () => {
  const parent = node("p", "Parent", {}, ["future", "free", "held"]);
  const nodes = [
    parent,
    node("future", "Future", {
      [LOCK_IDS.lockField]: [{ t: "str", v: '{"holder":"people","parts":["future"]}' }],
    }),
    node("free"),
    node("held", "Held", lockField("people", ["node"])),
  ];
  const change = (children: string[]) =>
    lockTxRefusal(
      { upserts: [{ ...parent, children }], removes: [] },
      graph(...nodes),
      PERSON,
      stateOf(...nodes),
    );
  expect(change(["free", "future", "held"])).toBeNull();
  expect(change(["free", "held", "future"])).toMatchObject({ id: "future", part: "place" });
  expect(change(["free", "held"])).toMatchObject({ id: "future", part: "place" });
});

describe("removal reads both sides and counts a placed lock on an empty field", () => {
  test("a placed scoped values lock counts when the field is empty, a declared field lock does not", () => {
    const placed = node(
      "n.emptied",
      "Emptied field",
      lockField("people", ["values"], ["f.amount"]),
    );
    const fieldLocked = node("n.tracked", "Tracked", { "f.other": [{ t: "str", v: "x" }] });
    const kitty = node(KITTY, "Kitty", declaration({ fields: { "f.tracked": {} } }));
    const nodes = [extensionsRoot(KITTY), kitty, placed, fieldLocked];
    const nodeOf = graph(...nodes);
    const stored = stateOf(...nodes);

    expect(
      lockTxRefusal({ upserts: [], removes: [placed.id] }, nodeOf, PERSON, stored),
    ).toMatchObject({ rule: "kept", id: placed.id, part: "value" });
    // The declared field lock names f.tracked; n.tracked carries no value in it.
    expect(
      lockTxRefusal({ upserts: [], removes: [fieldLocked.id] }, nodeOf, PERSON, stored),
    ).toBeNull();
    const kittyLocked = node("n.kitty-locked", "Kitty locked", lockField(KITTY, ["values"]));
    const kittyNodes = [...nodes, kittyLocked];
    expect(
      lockTxRefusal(
        { upserts: [], removes: [kittyLocked.id] },
        graph(...kittyNodes),
        AS_KITTY,
        stateOf(...kittyNodes),
      ),
    ).toBeNull();
  });

  test("a lock applied by the same write that moves a note into Trash still stops the removal", () => {
    const folder = node("sys.tag.kitty.folder", "folder", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
    });
    const kitty = node(
      KITTY,
      "Kitty",
      declaration({ tags: { [folder.id]: { parts: ["children"] } } }),
    );
    const note = node("n.note", "Note");
    const moved = {
      ...note,
      props: { [SYSTEM_IDS.typeField]: [{ t: "ref" as const, v: folder.id }] },
    };
    const nodes = [extensionsRoot(KITTY), kitty, folder, note];
    expect(
      lockTxRefusal(
        { upserts: [moved], deletes: [], removes: [note.id] },
        graph(...nodes),
        PERSON,
        stateOf(...nodes),
      ),
    ).toMatchObject({ rule: "kept", id: note.id, part: "children" });
  });
});

describe("field-definition deletion and retyping follow protected nodes", () => {
  const amount = node("f.amount", "amount", {
    [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }],
    [SYSTEM_IDS.fieldTypeField]: [{ t: "ref", v: SYSTEM_IDS.ftText }],
  });
  const tag = node("sys.tag.kitty.expense", "expense", {
    [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
    [SYSTEM_IDS.fieldsField]: [{ t: "ref", v: amount.id }],
    [LOCK_IDS.lockField]: [{ t: "str", v: JSON.stringify({ holder: KITTY, parts: ["fields"] }) }],
  });
  const slot = node("n.slot", "Empty slot", {
    [SYSTEM_IDS.typeField]: [{ t: "ref", v: tag.id }],
  });
  const valuesLocked = node("n.values", "Value", {
    [LOCK_IDS.lockField]: [{ t: "str", v: JSON.stringify({ holder: KITTY, parts: ["values"] }) }],
    [amount.id]: [{ t: "str", v: "held" }],
  });
  const kitty = node(KITTY, "Kitty", declaration({ tags: { [tag.id]: { parts: ["fields"] } } }));
  const nodes = [extensionsRoot(KITTY), kitty, tag, amount, slot, valuesLocked];
  const nodeOf = graph(...nodes);
  const stored = stateOf(...nodes);

  test("deleting a field is refused for a protected empty template slot and a value-locked node", () => {
    expect(
      lockTxRefusal({ upserts: [], removes: [amount.id] }, nodeOf, PERSON, stored),
    ).toMatchObject({ rule: "kept", id: slot.id, part: "fields", field: amount.id });
    expect(
      lockTxRefusal({ upserts: [], removes: [amount.id] }, nodeOf, PERSON, stored),
    ).not.toBeNull();
    // Removing the field node also touches n.values, which is value-locked in it.
    const refusal = lockTxRefusal({ upserts: [], removes: [amount.id] }, nodeOf, PERSON, stored);
    expect(refusal?.id).toBe(slot.id);
    const valueOnly = lockTxRefusal(
      { upserts: [], removes: [amount.id] },
      graph(extensionsRoot(KITTY), kitty, amount, valuesLocked),
      PERSON,
      stateOf(extensionsRoot(KITTY), kitty, amount, valuesLocked),
    );
    expect(valueOnly).toMatchObject({
      rule: "kept",
      id: valuesLocked.id,
      part: "value",
      field: amount.id,
    });
  });

  test("retyping a field is refused for protected nodes, while renaming or an unprotected field passes", () => {
    const retyped = {
      ...amount,
      props: {
        ...amount.props,
        [SYSTEM_IDS.fieldTypeField]: [{ t: "ref" as const, v: SYSTEM_IDS.ftNumber }],
      },
    };
    expect(
      lockTxRefusal({ upserts: [retyped], removes: [] }, nodeOf, PERSON, stored),
    ).toMatchObject({ rule: "kept", id: slot.id, part: "fields", field: amount.id });
    const renamed = {
      ...amount,
      text: "amount renamed",
      props: { ...amount.props, "my.setting": [{ t: "str" as const, v: "own" }] },
    };
    expect(lockTxRefusal({ upserts: [renamed], removes: [] }, nodeOf, PERSON, stored)).toBeNull();
    const other = node("f.other", "other", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }],
      [SYSTEM_IDS.fieldTypeField]: [{ t: "ref", v: SYSTEM_IDS.ftText }],
    });
    const otherRetyped = {
      ...other,
      props: {
        ...other.props,
        [SYSTEM_IDS.fieldTypeField]: [{ t: "ref" as const, v: SYSTEM_IDS.ftNumber }],
      },
    };
    const otherNodes = [...nodes, other];
    expect(
      lockTxRefusal(
        { upserts: [otherRetyped], removes: [] },
        graph(...otherNodes),
        PERSON,
        stateOf(...otherNodes),
      ),
    ).toBeNull();
  });
});

describe("legacy field attachments convert by effective scope", () => {
  const legacyLock = (
    id: string,
    holder: string,
    keeps: readonly string[],
    edit?: string,
  ): KbNode =>
    node(id, id, {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: LOCK_IDS.lockTag }],
      [LOCK_IDS.lockHolderField]: [{ t: "ref", v: holder }],
      [LOCK_IDS.lockKeepsField]: keeps.map((keep) => ({
        t: "ref" as const,
        v: `sys.lock.keeps.${keep}`,
      })),
      ...(edit === undefined ? {} : { [LOCK_IDS.lockEditField]: [{ t: "str" as const, v: edit }] }),
    });
  const field = node("sys.f.kitty.amount", "amount", {
    [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }],
  });

  test("an extension field attachment without values protection creates no declaration, and with it a values rule", () => {
    const noValues = legacyLock("sys.lock.kitty.nodeField", KITTY, ["node"]);
    const ignored = convertLegacyLocks(
      [
        extensionsRoot(KITTY),
        node(KITTY),
        noValues,
        node(field.id, "amount", { [LOCK_IDS.locksValuesField]: [{ t: "ref", v: noValues.id }] }),
      ],
      AT,
    );
    expect(declaredLocksOf(graph(...ignored.nodes)(KITTY))).toBeNull();
    const withValues = legacyLock("sys.lock.kitty.valueField", KITTY, ["values"], "edit");
    const fieldAttached = {
      ...field,
      props: {
        ...field.props,
        [LOCK_IDS.locksValuesField]: [
          { t: "ref" as const, v: noValues.id },
          { t: "ref" as const, v: withValues.id },
        ],
      },
    };
    const kitty = node(KITTY, "Kitty");
    const converted = convertLegacyLocks(
      [extensionsRoot(KITTY), kitty, fieldAttached, noValues, withValues],
      AT,
    );
    const byId = new Map(converted.nodes.map((item) => [item.id, item] as const));
    expect(declaredLocksOf(byId.get(KITTY))).toEqual({
      fields: { [field.id]: { edit: "edit" } },
    });
  });

  test("only a populated foreign field becomes a placed lock with a warning", () => {
    const old = legacyLock("sys.lock.kitty.old", KITTY, ["node", "values"], "ext.kitty.edit");
    const foreign = node("f.amount", "Amount", {
      [LOCK_IDS.locksValuesField]: [{ t: "ref", v: old.id }],
    });
    const note = node("n", "Note", { [foreign.id]: [{ t: "num", v: 4 }] });
    const plain = node("plain");
    const { nodes, warnings } = convertLegacyLocks(
      [extensionsRoot(KITTY), node(KITTY), old, foreign, note, plain],
      AT,
    );
    const read = graph(...nodes);
    expect(declaredLocksOf(read(KITTY))).toBeNull();
    expect(placedLocksOf(read(note.id))).toEqual([
      { holder: KITTY, parts: ["values"], fields: [foreign.id], edit: "edit" },
    ]);
    expect(placedLocksOf(read(plain.id))).toEqual([]);
    expect(warnings.join(" ")).toContain(foreign.id);
  });

  test("a non-extension field attachment keeps only values scoped to that field on nodes carrying it", () => {
    const holder = "n.holder";
    const valuesLock = legacyLock("sys.lock.other.values", holder, ["node", "values"]);
    const noValues = legacyLock("sys.lock.other.node", holder, ["node"]);
    const fieldAttached = {
      ...field,
      props: {
        ...field.props,
        [LOCK_IDS.locksValuesField]: [
          { t: "ref" as const, v: valuesLock.id },
          { t: "ref" as const, v: noValues.id },
        ],
      },
    };
    const carrying = node("n.carrying", "Carrying", {
      [field.id]: [{ t: "num", v: 1 }],
    });
    const notCarrying = node("n.plain", "Plain");
    const converted = convertLegacyLocks(
      [node(holder, "Holder"), fieldAttached, valuesLock, noValues, carrying, notCarrying],
      AT,
    );
    const byId = new Map(converted.nodes.map((item) => [item.id, item] as const));
    const entries = placedLocksOf(byId.get(carrying.id));
    expect(entries).toEqual([{ holder: "people", parts: ["values"], fields: [field.id] }]);
    expect(placedLocksOf(byId.get(notCarrying.id))).toEqual([]);
    expect(converted.warnings.some((line) => line.includes(holder))).toBe(true);
  });
});

test("only the holder may add or remove a tag protecting existing values, including at creation", () => {
  const tag = "sys.tag.kitty.amount";
  const kitty = node(
    KITTY,
    "Kitty",
    declaration({ tags: { [tag]: { parts: ["values"], fields: ["f.amount"] } } }),
  );
  const base = [extensionsRoot(KITTY), kitty];
  const plain = node("note", "Note", { "f.amount": [{ t: "num", v: 1 }] });
  const tagged = node(plain.id, plain.text, {
    ...plain.props,
    [SYSTEM_IDS.typeField]: [{ t: "ref", v: tag }],
  });
  const empty = node(plain.id, plain.text, { [SYSTEM_IDS.typeField]: [{ t: "ref", v: tag }] });
  for (const prior of [base, [...base, plain]]) {
    const write = { upserts: [tagged], removes: [] };
    expect(lockTxRefusal(write, graph(...prior), PERSON, stateOf(...prior))).toMatchObject({
      holder: KITTY,
    });
    expect(lockTxRefusal(write, graph(...prior), AS_KITTY, stateOf(...prior))).toBeNull();
  }
  for (const write of [
    { upserts: [empty], removes: [] },
    { upserts: [node(plain.id)], removes: [] },
    { upserts: [], removes: [plain.id] },
  ]) {
    expect(lockTxRefusal(write, graph(...base, empty), PERSON, stateOf(...base, empty))).toBeNull();
  }
});

test("child placement skips sibling scans when no active lock keeps node, and on single-row edits", () => {
  const todoTag = node("n.tag.todo", "todo", {
    [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
  });
  const sibIds = Array.from({ length: 200 }, (_, i) => `n.sib-${i}`);
  const siblings = sibIds.map((id) =>
    node(id, id, { [SYSTEM_IDS.typeField]: [{ t: "ref", v: todoTag.id }] }),
  );
  const parent = node("n.parent", "Parent", {}, sibIds);
  const countReads = (nodes: KbNode[], write: { upserts: KbNode[]; removes: NodeId[] }) => {
    const base = graph(...nodes);
    const stored = stateOf(...nodes);
    let siblingReads = 0;
    const reader = (id: NodeId) => {
      if (id.startsWith("n.sib-")) siblingReads += 1;
      return base(id);
    };
    const refusal = lockTxRefusal(write, reader, PERSON, stored);
    return { refusal, siblingReads };
  };

  // Active non-node locks (values tag lock + placed children lock): bulk reverse reads 0 siblings.
  const valuesKitty = node(
    KITTY,
    "Kitty",
    declaration({ tags: { "sys.tag.kitty.expense": { parts: ["values"] } } }),
  );
  const pinned = node("n.pinned", "Pinned", lockField("people", ["children"]));
  const nonNodeGraph = [extensionsRoot(KITTY), valuesKitty, pinned, todoTag, parent, ...siblings];
  const reversed = { upserts: [{ ...parent, children: sibIds.toReversed() }], removes: [] };
  expect(countReads(nonNodeGraph, reversed)).toEqual({ refusal: null, siblingReads: 0 });

  // Active unrelated node locks: single-row delete and single-row move inspect only the moved row.
  const nodeKitty = node(
    KITTY,
    "Kitty",
    declaration({ tags: { "sys.tag.kitty.expense": { parts: ["node"] } } }),
  );
  const lockedOther = node("n.other", "Other", lockField("people", ["node"]));
  const nodeLockGraph = [
    extensionsRoot(KITTY),
    nodeKitty,
    lockedOther,
    todoTag,
    parent,
    ...siblings,
  ];
  const delOne = {
    upserts: [{ ...parent, children: sibIds.filter((id) => id !== "n.sib-100") }],
    removes: ["n.sib-100"],
  };
  const moveOne = {
    upserts: [{ ...parent, children: ["n.sib-100", ...sibIds.filter((id) => id !== "n.sib-100")] }],
    removes: [],
  };
  expect(countReads(nodeLockGraph, delOne)).toEqual({ refusal: null, siblingReads: 1 });
  expect(countReads(nodeLockGraph, moveOne)).toEqual({ refusal: null, siblingReads: 1 });
});

describe("stripping #tag or #field cannot bypass schema protection", () => {
  test("stripping #tag then deleting a tag extending a declared locked tag is refused", () => {
    const expenseTag = "sys.tag.kitty.expense";
    const kitty = node(
      KITTY,
      "Kitty",
      declaration({ tags: { [expenseTag]: { parts: ["node"] } } }),
    );
    const myTag = node("n.mytag", "mytag", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
      [SYSTEM_IDS.extendsField]: [{ t: "ref", v: expenseTag }],
    });
    const note = node("n.note", "Note", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: myTag.id }],
    });
    const stripped = node(myTag.id, myTag.text, {
      [SYSTEM_IDS.extendsField]: [{ t: "ref", v: expenseTag }],
    });
    const afterStrip = [extensionsRoot(KITTY), kitty, stripped, note];
    expect(
      lockTxRefusal(
        { upserts: [], removes: [myTag.id] },
        graph(...afterStrip),
        PERSON,
        stateOf(...afterStrip),
      ),
    ).toMatchObject({ rule: "kept", id: note.id, part: "lock" });
  });

  test("stripping #tag then deleting a tag whose template a fields lock counts is refused", () => {
    const field = node("f.note", "note", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }],
    });
    const tmpl = node("n.tmpl", "tmpl", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
      [SYSTEM_IDS.fieldsField]: [{ t: "ref", v: field.id }],
    });
    const locked = node("n.locked", "Locked", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: tmpl.id }],
      ...lockField("people", ["fields"]),
    });
    const stripped = node(tmpl.id, tmpl.text, {
      [SYSTEM_IDS.fieldsField]: [{ t: "ref", v: field.id }],
    });
    const afterStrip = [field, stripped, locked];
    expect(
      lockTxRefusal(
        { upserts: [], removes: [tmpl.id] },
        graph(...afterStrip),
        PERSON,
        stateOf(...afterStrip),
      ),
    ).toMatchObject({ rule: "kept", id: locked.id, part: "fields", field: field.id });
  });

  test("stripping #field from a field named by a values lock is refused", () => {
    const field = node("f.amount", "amount", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }],
    });
    const locked = node("n.locked", "Locked", lockField("people", ["values"], [field.id]));
    const nodes = [field, locked];
    expect(
      lockTxRefusal(
        { upserts: [node(field.id, field.text)], removes: [] },
        graph(...nodes),
        PERSON,
        stateOf(...nodes),
      ),
    ).toMatchObject({ rule: "kept", id: locked.id, part: "value", field: field.id });
  });
});

test("deleting a field named only by a declared values rule is allowed when no node holds a value", () => {
  const emptyField = node("f.empty", "empty", {
    [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }],
  });
  const tag = node("sys.tag.kitty.expense", "expense", {
    [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
    [SYSTEM_IDS.fieldsField]: [{ t: "ref", v: emptyField.id }],
  });
  const kitty = node(
    KITTY,
    "Kitty",
    declaration({ tags: { [tag.id]: { parts: ["values"], fields: [emptyField.id] } } }),
  );
  const emptyNote = node("n.empty", "Empty", {
    [SYSTEM_IDS.typeField]: [{ t: "ref", v: tag.id }],
  });
  const nodes = [extensionsRoot(KITTY), kitty, tag, emptyField, emptyNote];
  expect(
    lockTxRefusal(
      { upserts: [], removes: [emptyField.id] },
      graph(...nodes),
      PERSON,
      stateOf(...nodes),
    ),
  ).toBeNull();
});

test("removing a node-locked child from its parent list is refused with place", () => {
  const child = node("n.child", "Child", lockField("people", ["node"]));
  const parent = node("n.parent", "Parent", {}, [child.id]);
  const nodes = [parent, child];
  expect(
    lockTxRefusal(
      { upserts: [{ ...parent, children: [] }], removes: [] },
      graph(...nodes),
      PERSON,
      stateOf(...nodes),
    ),
  ).toMatchObject({ rule: "kept", id: child.id, part: "place" });
  expect(
    lockGestureRefusal({ kind: "move", id: child.id, parentId: parent.id }, graph(...nodes)),
  ).toMatchObject({ rule: "kept", id: child.id, part: "place" });
});

test("deleting a parent of a note with a values lock over everything says deletion", () => {
  const child = node("n.child", "Child", lockField("people", ["values"]));
  const parent = node("n.parent", "Parent", {}, [child.id]);
  const nodes = [parent, child];
  const refusal = lockTxRefusal(
    { upserts: [], removes: [parent.id, child.id] },
    graph(...nodes),
    PERSON,
    stateOf(...nodes),
  );
  expect(refusal).toMatchObject({ rule: "kept", id: child.id, part: "delete" });
  if (refusal !== null) expect(writeRefusalMessage(refusal)).toContain("deletion is locked");
});

test("deleting an empty field checks every values lock and counts carried slots only for placed locks", () => {
  const fieldA = node("f.a", "a", { [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }] });
  const slotTag = node("n.tag.slot", "slot", {
    [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
    [SYSTEM_IDS.fieldsField]: [{ t: "ref", v: fieldA.id }],
  });
  const kittyTag = node("sys.tag.kitty.expense", "expense", {
    [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
    [SYSTEM_IDS.fieldsField]: [{ t: "ref", v: fieldA.id }],
  });
  const kittyDeclared = node(
    KITTY,
    "Kitty",
    declaration({ tags: { [kittyTag.id]: { parts: ["values"], fields: [fieldA.id] } } }),
  );
  const kittyPlain = node(KITTY, "Kitty");

  const runCase = (placedEntries: PropValue[], carriesSlot: boolean, withDeclared = false) => {
    const target = node("n.target", "Target", {
      ...(carriesSlot
        ? { [SYSTEM_IDS.typeField]: [{ t: "ref", v: withDeclared ? kittyTag.id : slotTag.id }] }
        : {}),
      ...(placedEntries.length > 0 ? { [LOCK_IDS.lockField]: placedEntries } : {}),
    });
    const nodes = [
      extensionsRoot(KITTY),
      withDeclared ? kittyDeclared : kittyPlain,
      slotTag,
      kittyTag,
      fieldA,
      target,
    ];
    return lockTxRefusal(
      { upserts: [], removes: [fieldA.id] },
      graph(...nodes),
      PERSON,
      stateOf(...nodes),
    );
  };

  const peopleAll: PropValue = {
    t: "str",
    v: JSON.stringify({ holder: "people", parts: ["values"] }),
  };
  const kittyNamed: PropValue = {
    t: "str",
    v: JSON.stringify({ holder: KITTY, parts: ["values"], fields: [fieldA.id] }),
  };
  expect(runCase([peopleAll], true)).toMatchObject({ rule: "kept", id: "n.target", field: "f.a" });
  expect(runCase([peopleAll], false)).toBeNull();
  expect(runCase([kittyNamed], true)).toMatchObject({
    rule: "kept",
    id: "n.target",
    holder: KITTY,
    field: "f.a",
  });
  expect(runCase([peopleAll, kittyNamed], true)).toMatchObject({
    rule: "kept",
    id: "n.target",
    field: "f.a",
  });
  expect(runCase([peopleAll, kittyNamed], false)).toMatchObject({
    rule: "kept",
    id: "n.target",
    holder: KITTY,
    field: "f.a",
  });
  expect(runCase([], true, true)).toBeNull();
});

test("creating a tag that extends a declared locked tag is refused when notes already reference its id", () => {
  const expenseTag = "sys.tag.kitty.expense";
  const kitty = node(KITTY, "Kitty", declaration({ tags: { [expenseTag]: { parts: ["node"] } } }));
  const victim = node("n.victim", "Victim", {
    [SYSTEM_IDS.typeField]: [{ t: "ref", v: "n.reused" }],
  });
  const created = node("n.reused", "Reused", {
    [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
    [SYSTEM_IDS.extendsField]: [{ t: "ref", v: expenseTag }],
  });
  const nodes = [extensionsRoot(KITTY), kitty, victim];
  expect(
    lockTxRefusal({ upserts: [created], removes: [] }, graph(...nodes), PERSON, stateOf(...nodes)),
  ).toMatchObject({ rule: "kept", id: victim.id, holder: KITTY, part: "lock" });
  expect(
    lockTxRefusal(
      { upserts: [created], removes: [] },
      graph(...nodes),
      AS_KITTY,
      stateOf(...nodes),
    ),
  ).toBeNull();
});

test("the page reads one policy per graph snapshot, including value and movement gestures", () => {
  const bill = node("bill", "Dinner", lockField("people", ["node", "values"]));
  const parent = node("parent", "Trips", {}, [bill.id]);
  const nodes = graph(extensionsRoot(KITTY), node(KITTY, "Kitty"), bill, parent);
  let reads = 0;
  const lookup = (id: string) => {
    if (id === SYSTEM_IDS.extensionsRoot) reads++;
    return nodes(id);
  };
  expect(lockGestureRefusal({ kind: "text", id: bill.id }, lookup)?.by).toBe("people");
  expect(lockGestureRefusal({ kind: "value", id: bill.id, field: "sum" }, lookup)).toMatchObject({
    field: "sum",
    holder: "people",
  });
  expect(lockGestureRefusal({ kind: "move", id: bill.id, parentId: parent.id }, lookup)?.by).toBe(
    "people",
  );
  expect(lockGestureRefusal({ kind: "text", id: parent.id }, lookup)).toBeNull();
  expect(reads).toBe(1);
  expect(lockGestureRefusal({ kind: "text", id: bill.id }, graph(node(bill.id)))).toBeNull();
});
