/**
 * A row rests closed exactly when opening it would show something
 * (DESIGN-UI.md → Outline editor, "Expansion is the reader's").
 */
import { describe, expect, it } from "vitest";
import { bundledSeed } from "@kb/bundled";
import type { WireNode } from "@kb/contracts";
import { present, type PropValue, SYSTEM_IDS } from "@kb/model";
import {
  outlineInstanceKey,
  resolveRowChrome,
  schemaOf,
  wireToOutlineMap,
  WORKSPACE_ROOT_ID,
} from "@kb/ui-sdk";

const ISO = "2026-12-25T00:00:00.000Z";
const ref = (v: string): PropValue => ({ t: "ref", v });

function node(id: string, props: WireNode["props"] = {}, children: string[] = []): WireNode {
  return { id, text: id, props, children, createdAt: ISO, updatedAt: ISO };
}
const kind = (id: string) => ({ [SYSTEM_IDS.typeField]: [ref(id)] });
const field = (id: string, show?: string) =>
  node(id, {
    ...kind(SYSTEM_IDS.field),
    ...(show === undefined ? {} : { [SYSTEM_IDS.showField]: [ref(show)] }),
  });
const tag = (id: string, fields: string[], extended: string[] = []) =>
  node(id, {
    ...kind(SYSTEM_IDS.tag),
    [SYSTEM_IDS.fieldsField]: fields.map(ref),
    [SYSTEM_IDS.extendsField]: extended.map(ref),
  });

const DEFINITIONS = [
  ...bundledSeed(ISO),
  field("f.status"),
  field("f.chip", "sys.show.hidden"),
  field("f.never", SYSTEM_IDS.showNever),
  tag("t.bare", []),
  tag("t.task", ["f.status"]),
  tag("t.bug", [], ["t.task"]),
  tag("t.quiet", ["f.never"]),
  tag("t.chip", ["f.chip"]),
];

/** Whether the outline's row of each node rests closed, and whether it can open there. */
function rowsOf(content: readonly WireNode[]) {
  const wireNodes = [...DEFINITIONS, ...content];
  const rows = wireToOutlineMap(wireNodes);
  const schema = schemaOf({ wireNodes });
  return (id: string) => {
    const row = present(rows.get(id), id);
    const chrome = resolveRowChrome({
      node: row,
      schema,
      view: null,
      instanceKey: outlineInstanceKey(id, rows),
      open: true,
      showDebugFields: false,
    });
    return { restsClosed: row.collapsed, canOpen: chrome.isExpandable };
  };
}

/** Every choice of up to two of `from`. */
const pairs = (from: readonly string[]): string[][] => [
  [],
  ...from.map((id) => [id]),
  ...from.flatMap((a, i) => from.slice(i + 1).map((b) => [a, b])),
];

describe("a row at rest", () => {
  const CLOSED = { restsClosed: true, canOpen: true };
  const LEAF = { restsClosed: false, canOpen: false };

  it.each([
    ["a tag with no settings", node("n", kind(SYSTEM_IDS.tag)), CLOSED],
    ["a task with no values", node("n", kind("t.task")), CLOSED],
    ["a task by inheritance", node("n", kind("t.bug")), CLOSED],
    ["a task with one value", node("n", { ...kind("t.task"), "f.status": [ref("x")] }), CLOSED],
    ["a row whose fields are chips", node("n", kind("t.chip")), CLOSED],
    ["a query", node("n", { [SYSTEM_IDS.queryField]: [{ t: "str", v: "[:find ?id]" }] }), CLOSED],
    ["an untagged row", node("n"), LEAF],
    ["a tag that brings no field", node("n", kind("t.bare")), LEAF],
    ["a tag that brings a field shown never", node("n", kind("t.quiet")), LEAF],
  ])("%s", (_name, row, expected) => {
    expect(rowsOf([row])("n")).toEqual(expected);
  });

  it("a reference rests as the node it shows does", () => {
    const at = rowsOf([
      node("n.parent", {}, ["n.child"]),
      node("n.child"),
      node("n.to-parent", { [SYSTEM_IDS.refTargetField]: [ref("n.parent")] }),
      node("n.to-child", { [SYSTEM_IDS.refTargetField]: [ref("n.child")] }),
      node("n.to-nothing", { [SYSTEM_IDS.refTargetField]: [ref("n.gone")] }),
    ]);
    expect(at("n.to-parent")).toEqual(CLOSED);
    expect(at("n.to-child")).toEqual(LEAF);
    expect(at("n.to-nothing")).toEqual(LEAF);
  });

  it("rests closed exactly when it can open, whatever it holds, and so does a reference to it", () => {
    const tags = pairs(["t.bare", "t.task", "t.bug", "t.quiet", "t.chip", SYSTEM_IDS.tag]);
    const fields = pairs(["f.status", "f.chip", "f.never"]);
    const content = tags.flatMap((on, t) =>
      fields.flatMap((held, f) =>
        [[], ["n.child"]].map((children) =>
          node(
            `n.${t}.${f}.${children.length}`,
            {
              [SYSTEM_IDS.typeField]: on.map(ref),
              ...Object.fromEntries(held.map((id) => [id, [{ t: "str" as const, v: "x" }]])),
            },
            children,
          ),
        ),
      ),
    );
    const references = content.map(({ id }) =>
      node(`to.${id}`, { [SYSTEM_IDS.refTargetField]: [ref(id)] }),
    );
    const at = rowsOf([node("n.child"), ...content, ...references]);
    const states = [...content, ...references].map(({ id }) => ({ id, ...at(id) }));
    expect(states.filter(({ restsClosed, canOpen }) => restsClosed !== canOpen)).toEqual([]);
    // Both kinds of row are among them.
    expect(new Set(states.map(({ canOpen }) => canOpen))).toEqual(new Set([true, false]));
  });

  it("the workspace itself is open", () => {
    expect(wireToOutlineMap(DEFINITIONS).get(WORKSPACE_ROOT_ID)?.collapsed).toBe(false);
  });
});
