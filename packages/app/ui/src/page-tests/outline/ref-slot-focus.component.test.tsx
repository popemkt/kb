/**
 * The options search opens when a person asks: Enter, F2, a click or the first
 * character typed. Neither the slot being empty nor the focus arriving on it
 * opens anything, so Tab goes through it (DESIGN-UI.md → Field values, "Keys").
 *
 * Static markup pins what each state renders (ref-editor.test.tsx); this pins
 * the transitions.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Window } from "happy-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { present } from "@kb/model";
import type { WireNode } from "@kb/contracts";
import { fieldContextOf, type PropValue } from "@kb/ui-sdk";
import { useGraphStore } from "@/stores/graph.store";
import { resetOutlineStore } from "@/test-support/outline-store";
import { FieldValueStack, outlineSource } from "@kb/outline-ui";

const ISO = "2026-08-08T05:00:00.000Z";

function wire(partial: Pick<WireNode, "id" | "text"> & Partial<WireNode>): WireNode {
  return { props: {}, children: [], createdAt: ISO, updatedAt: ISO, ...partial };
}

function seed() {
  resetOutlineStore();
  useGraphStore
    .getState()
    .hydrateFromWire(
      [
        wire({ id: "n.host", text: "Host" }),
        wire({ id: "n.target", text: "Target one" }),
        wire({ id: "n.other", text: "Target two" }),
      ],
      1,
      "fixtures",
    );
}

async function press(el: Element | undefined, key: string): Promise<void> {
  await act(async () => {
    el?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

describe("ref slot focus behaviour", () => {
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
    g.FocusEvent = dom.FocusEvent;
    g.Node = dom.Node;
    g.CSS = { escape: (s: string) => s };
  });

  beforeEach(() => {
    seed();
    container = dom.document.createElement("div") as unknown as HTMLDivElement;
    dom.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function render(values: PropValue[]) {
    await act(async () => {
      root.render(
        <FieldValueStack
          nodeId="n.host"
          fieldId="f.link"
          fieldType="ref"
          values={values}
          context={fieldContextOf(outlineSource())}
          readOnly={false}
          onFollow={() => undefined}
        />,
      );
    });
  }

  const inputs = () => container.querySelectorAll("input");
  const listboxes = () => container.querySelectorAll('[role="listbox"]');
  const placeholder = () =>
    container.querySelector('[data-ref-slot="closed"]') as HTMLElement | null;
  const firstSlot = () =>
    present(container.querySelector<HTMLElement>("[data-value-slot]"), "the slot");

  it("an unset field renders one closed placeholder, no dropdown", async () => {
    await render([]);
    expect(placeholder()).toBeTruthy();
    expect(inputs().length).toBe(0);
    expect(listboxes().length).toBe(0);
  });

  it("the focus arriving on it opens nothing: it is a named Tab stop", async () => {
    await render([]);
    const slot = firstSlot();
    await act(async () => slot.focus());
    expect(document.activeElement).toBe(slot);
    expect(slot.tabIndex).toBe(0);
    expect(slot.getAttribute("aria-label")).toBe("Set value");
    expect(inputs().length).toBe(0);
  });

  it.each([
    ["Enter", ""],
    ["F2", ""],
    ["t", "t"],
  ])("%s opens the search on it, and Tab closes it again", async (key, query) => {
    await render([]);
    const slot = firstSlot();
    await act(async () => slot.focus());
    await act(async () => {
      slot.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    });
    const [input] = inputs();
    expect(input?.value).toBe(query);
    expect(document.activeElement).toBe(input);
    expect(listboxes().length).toBe(1);
    // Tab is the browser's: the input is left, which closes it.
    const tab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    await act(async () => void input?.dispatchEvent(tab));
    expect(tab.defaultPrevented).toBe(false);
    await act(async () => input?.blur());
    expect(inputs().length).toBe(0);
    expect(placeholder()).toBeTruthy();
  });

  it.each([
    ["an unset field", []],
    ["a field that holds one", [{ t: "ref", v: "n.target" }]],
  ] satisfies [string, PropValue[]][])(
    "Escape in the picker of %s hands the keyboard to the field's last value",
    async (_, values) => {
      await render(values);
      const slot = firstSlot();
      await act(async () => slot.focus());
      await press(slot, "Enter");
      expect(document.activeElement).toBe(inputs()[0]);
      await press(inputs()[0], "Escape");
      expect(inputs().length).toBe(0);
      expect(document.activeElement).toBe(firstSlot());
    },
  );

  it("a click on it opens the search", async () => {
    await render([]);
    await act(async () => firstSlot().click());
    expect(inputs().length).toBe(1);
  });

  it("the inline + opens the field's picker, already focused and listing", async () => {
    await render([{ t: "ref", v: "n.target" }]);
    expect(inputs().length).toBe(0);
    const addValue = container.querySelector<HTMLElement>('[data-add-value="true"]');
    await act(async () => {
      present(addValue, "+").click();
    });
    expect(inputs().length).toBe(1);
    expect(listboxes().length).toBe(1);
  });

  it("a filled ref still opens the search when its value is clicked", async () => {
    await render([{ t: "ref", v: "n.target" }]);
    const found = container.querySelector('[data-node-row="true"][data-node-id="n.target"]');
    const row = present(found instanceof HTMLElement ? found : null, "row");
    await act(async () => {
      row.click();
    });
    expect(inputs().length).toBe(1);
  });
});
