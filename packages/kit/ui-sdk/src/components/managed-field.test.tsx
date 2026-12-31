/**
 * A field a family manages shows at rest under a note naming the family,
 * and edits after the person's one step, which they can take back; a field
 * nobody manages edits as ever, and a system node's field stays closed.
 */
import { lockRecords } from "@kb/bundled";
import { SYSTEM_IDS, extensionNodeId } from "@kb/model";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Window } from "happy-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { testBrowserHost, testHostPlugin } from "@kb/ui-test-kit";
import { syncUiPlugins } from "../lib/plugins";
import { schemaOfGraph, type SchemaIndex } from "../lib/schema";
import type { OutlineNode } from "../lib/types";
import { useFieldWrite } from "../lib/field-write";
import { ManagedNote } from "./managed-field";

function node(id: string, text: string, props: OutlineNode["props"] = {}): OutlineNode {
  const at = "2026-11-11T00:00:00.000Z";
  return {
    id,
    text,
    parentId: null,
    children: [],
    collapsed: false,
    props,
    createdAt: at,
    updatedAt: at,
    tags: [],
  };
}

const KITTY = extensionNodeId("kitty");
const schema: SchemaIndex = schemaOfGraph(
  new Map(
    [
      node("fam.days", "Days"),
      node(KITTY, "Kitty"),
      node("f.key", "period", { [SYSTEM_IDS.managedByField]: [{ t: "ref", v: "fam.days" }] }),
      node("f.locked", "amount", {
        [SYSTEM_IDS.managedByField]: [{ t: "ref", v: KITTY }],
      }),
      node("f.note", "note"),
      node("day", "Wed, Nov 11", {
        [lockRecords.ids.lockField]: [
          {
            t: "str",
            v: JSON.stringify({ holder: KITTY, parts: ["values"], fields: ["f.locked"] }),
          },
        ],
      }),
    ].map((n) => [n.id, n]),
  ),
);

/** A row as an editor draws one: its writing, and the note when managed. */
function Row(props: { nodeId: string; fieldId: string; valueOnly?: boolean }) {
  const { readOnly, managed } = useFieldWrite(props.nodeId, props.fieldId, schema, props.valueOnly);
  return createElement(
    "div",
    { "data-read-only": String(readOnly) },
    managed === null ? null : createElement(ManagedNote, { managed }),
  );
}

describe("a managed field's row", () => {
  let dom: Window;
  let container: HTMLDivElement;
  let root: Root;

  beforeAll(() => {
    dom = new Window();
    const g = globalThis as Record<string, unknown>;
    g.window = dom;
    g.document = dom.document;
    g.HTMLElement = dom.HTMLElement;
    g.Node = dom.Node;
    g.IS_REACT_ACT_ENVIRONMENT = true;
  });

  beforeEach(() => {
    syncUiPlugins([testHostPlugin(testBrowserHost())]);
    container = dom.document.createElement("div") as unknown as HTMLDivElement;
    dom.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    syncUiPlugins([]);
  });

  const draw = (nodeId: string, fieldId: string, valueOnly = false) =>
    act(async () => root.render(createElement(Row, { nodeId, fieldId, valueOnly })));
  const readOnly = () =>
    container.querySelector("[data-read-only]")?.getAttribute("data-read-only");
  const note = () => container.querySelector("[data-managed-note]");

  it("shows at rest, naming its family, and edits after Edit until Done", async () => {
    await draw("day", "f.key");
    expect(readOnly()).toBe("true");
    expect(note()?.getAttribute("data-managed-note")).toBe("at-rest");
    expect(note()?.textContent).toBe("managed by DaysEdit");

    await act(async () => note()?.querySelector("button")?.click());
    expect(readOnly()).toBe("false");
    expect(note()?.getAttribute("data-managed-note")).toBe("editing");
    expect(note()?.querySelector("button")?.textContent).toBe("Done");

    await act(async () => note()?.querySelector("button")?.click());
    expect(readOnly()).toBe("true");
  });

  it("offers no step where only the values are drawn, as in a table's cell", async () => {
    await draw("day", "f.key", true);
    expect(readOnly()).toBe("true");
    expect(note()).toBeNull();

    await draw("day", "f.note", true);
    expect(readOnly()).toBe("false");
  });

  it("a field nobody manages edits with no note", async () => {
    await draw("day", "f.note");
    expect(readOnly()).toBe("false");
    expect(note()).toBeNull();
  });

  it("a system node's field it does not configure stays closed, managed or not", async () => {
    await draw("sys.some.node", "f.key");
    expect(readOnly()).toBe("true");
    expect(note()).toBeNull();
  });

  it("shows a value-locked field read-only at rest with no Edit unlock", async () => {
    await draw("day", "f.locked");
    expect(readOnly()).toBe("true");
    expect(note()).toBeNull();
  });
});
