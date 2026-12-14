/**
 * A field's form in the rendered outline (DESIGN-UI.md → Field values →
 * a field's form): a row form draws the label beside its values, a value
 * form the values only (no name, the glyph kept), and an inline form the
 * values on the node's own line — so the section draws no row for it.
 * Chips are their show's, form or none.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Window } from "happy-dom";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { WireNode } from "@kb/contracts";
import { syncUiPlugins, useGraphRead } from "@kb/ui-sdk";
import { bundledSeed } from "@kb/bundled";
import { present, SYSTEM_IDS, type PropValue } from "@kb/model";
import { useDebugFieldsStore } from "@/stores/debug-fields.store";
import { useGraphStore } from "@/stores/graph.store";
import { resetOutlineStore } from "@/test-support/outline-store";
import { syncPagePlugins } from "@/test-support/page-plugins";
import { outlineUiPlugin } from "@/test-support/outline-plugin";
import { FieldsSection, useRowFields } from "@kb/outline-ui";

const ISO = "2026-11-24T05:00:00.000Z";

function wire(partial: Pick<WireNode, "id" | "text"> & Partial<WireNode>): WireNode {
  return { props: {}, children: [], createdAt: ISO, updatedAt: ISO, ...partial };
}

const field = (id: string, props: Record<string, PropValue[]> = {}) =>
  wire({
    id,
    text: id.slice(2),
    props: { [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }], ...props },
  });
const form = (option: string) => ({ [SYSTEM_IDS.formField]: [{ t: "ref" as const, v: option }] });

/** The section as a row draws it, with the inline form left to the node's line. */
function Section({ inline }: { inline: ReadonlySet<string> }) {
  const { outline } = useGraphRead();
  const fields = useRowFields(outline.get("n.e"), "n.e", "tree/n.e");
  return (
    <FieldsSection
      nodeId="n.e"
      depth={0}
      instanceKey="tree/n.e"
      props={fields.props}
      inline={inline}
      opened={new Set(fields.opened.keys())}
      onOpen={fields.openField}
      onClose={fields.closeField}
      landing={fields.landing}
      onLanded={fields.landNothing}
    />
  );
}

function graph(): WireNode[] {
  return [
    present(
      bundledSeed(ISO).find((n) => n.id === SYSTEM_IDS.typeField),
      SYSTEM_IDS.typeField,
    ),
    field("f.plain"),
    field("f.valonly", form(SYSTEM_IDS.formValue)),
    field("f.inline", form(SYSTEM_IDS.formInline)),
    field("f.inline-hidden", {
      [SYSTEM_IDS.showField]: [{ t: "ref" as const, v: SYSTEM_IDS.showHidden }],
      ...form(SYSTEM_IDS.formInline),
    }),
    wire({
      id: "t.expense",
      text: "expense",
      props: {
        [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
        [SYSTEM_IDS.fieldsField]: ["f.plain", "f.valonly", "f.inline", "f.inline-hidden"].map(
          (v) => ({ t: "ref" as const, v }),
        ),
      },
    }),
    wire({
      id: "n.e",
      text: "Dinner",
      props: {
        [SYSTEM_IDS.typeField]: [{ t: "ref", v: "t.expense" }],
        "f.plain": [{ t: "str", v: "with friends" }],
        "f.valonly": [{ t: "str", v: "€360.00" }],
        "f.inline": [{ t: "str", v: "Me" }],
        "f.inline-hidden": [{ t: "str", v: "quiet" }],
      },
    }),
  ];
}

describe("field display: form", () => {
  let dom: Window;
  let container: HTMLDivElement;
  let root: Root;

  beforeAll(() => {
    dom = new Window();
    const g = globalThis as Record<string, unknown>;
    g.window = dom;
    g.document = dom.document;
    g.HTMLElement = dom.HTMLElement;
    g.KeyboardEvent = dom.KeyboardEvent;
    g.MouseEvent = dom.MouseEvent;
    g.Node = dom.Node;
    g.CSS = { escape: (s: string) => s };
    syncPagePlugins([outlineUiPlugin]);
  });

  afterAll(() => syncUiPlugins([]));

  beforeEach(() => {
    resetOutlineStore();
    useGraphStore.getState().hydrateFromWire(graph(), 1, "fixtures");
    useDebugFieldsStore.setState({ ids: new Set() });
    container = dom.document.createElement("div") as unknown as HTMLDivElement;
    dom.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function render(inline: ReadonlySet<string>) {
    await act(async () => {
      root.render(<Section inline={inline} />);
    });
  }

  const drawn = () =>
    [...container.querySelectorAll("[data-field-values]")].map((el) =>
      el.getAttribute("data-field-values"),
    );

  it("draws a row form with its label, a value form without one, and no row for an inline form", async () => {
    await render(new Set(["f.inline"]));
    expect(drawn()).toEqual(["f.plain", "f.valonly"]);
    const valueRow = present(
      container.querySelector('[data-field-row][data-field="f.valonly"]'),
      "the value row",
    );
    expect(valueRow.hasAttribute("data-field-label-hidden")).toBe(true);
    expect(valueRow.querySelector("[data-field-name]")).toBeNull();
    expect(valueRow.querySelector("svg")).not.toBeNull();
    expect(valueRow.getAttribute("aria-label")).toBe("valonly");
    // The labelled row keeps its name.
    const plainRow = present(
      container.querySelector('[data-field-row][data-field="f.plain"]'),
      "the labelled row",
    );
    expect(plainRow.hasAttribute("data-field-label-hidden")).toBe(false);
    expect(plainRow.querySelector("[data-field-name]")?.textContent).toBe("plain");
  });

  it("draws an inline form's row when the line does not take it (a row view, the page)", async () => {
    await render(new Set());
    expect(drawn()).toEqual(["f.plain", "f.valonly", "f.inline"]);
  });

  it("keeps a hidden field a chip, whatever its form says", async () => {
    await render(new Set(["f.inline"]));
    expect(container.querySelector('[data-field-chip="f.inline-hidden"]')?.textContent).toBe(
      "inline-hidden",
    );
    expect(
      container.querySelector('[data-fields-for="n.e"] [data-field-values="f.inline-hidden"]'),
    ).toBeNull();
  });
});
