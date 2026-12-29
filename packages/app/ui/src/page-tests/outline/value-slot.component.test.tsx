/**
 * The slot owns the gestures, for every kind: a surface draws, the slot
 * decides what a click and a key do. These pin the keyboard half of that —
 * Enter keeps an edit, Escape puts the value back — and that a key an editing
 * slot receives never reaches the outline behind it.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { present, type FieldType, fieldTypeValue, SYSTEM_IDS } from "@kb/model";
import { answersOver, GraphIndex, installDomGlobals, type InstalledDom } from "@kb/ui-test-kit";
import {
  derivedWith,
  resolveAllowedRefIds,
  fieldContextOf,
  TAG_PALETTE,
  wireToOutlineMap,
  type FieldHandle,
  type FollowHow,
  type FollowTarget,
  type NodeMap,
  type PropValue,
  schemaOfGraph,
  serializeEditable,
} from "@kb/ui-sdk";
import { renderToStaticMarkup } from "react-dom/server";
import type { WireNode } from "@kb/contracts";
import { fixtureGraph } from "@/api/fixture-graph";
import { stubOutlineNode } from "@/catalog/fixtures";
import { useGraphStore } from "@/stores/graph.store";
import { useUiStore } from "@/stores/ui.store";
import { outlineUiPlugin } from "@/test-support/outline-plugin";
import { syncPagePlugins } from "@/test-support/page-plugins";
import {
  FieldValueStack,
  formatNumber,
  numberEditText,
  outlineNodes,
  ValueSlot,
} from "@kb/outline-ui";

const noNodes: NodeMap = new Map();
const context = fieldContextOf({ schema: schemaOfGraph(noNodes), nodes: noNodes, queries: null });

describe("ValueSlot gestures", () => {
  let dom: InstalledDom;
  let container: HTMLDivElement;
  let root: Root;
  let committed: PropValue[];
  let leaked: number;

  beforeAll(() => {
    dom = installDomGlobals();
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterAll(() => {
    delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
    dom.restore();
  });

  beforeEach(() => {
    committed = [];
    leaked = 0;
    container = dom.window.document.createElement("div") as unknown as HTMLDivElement;
    dom.window.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function mount(value: PropValue) {
    await act(async () => {
      root.render(
        createElement(
          "div",
          { onKeyDown: () => (leaked += 1) },
          createElement(ValueSlot, {
            value,
            fieldType: "text",
            fieldId: "f.value",
            context,
            onCommit: (next: PropValue) => committed.push(next),
            onFollow: () => undefined,
          }),
        ),
      );
    });
    return present(container.querySelector<HTMLElement>('[data-value-slot="text"]'), "slot");
  }

  const editable = () =>
    present(container.querySelector<HTMLElement>('[data-editable-text="true"]'), "editable");

  async function press(key: string) {
    await act(async () => {
      editable().dispatchEvent(
        new dom.window.KeyboardEvent("keydown", {
          key,
          bubbles: true,
          cancelable: true,
        }) as unknown as Event,
      );
    });
  }

  it("a click on the slot opens its editor in place", async () => {
    const slot = await mount({ t: "str", v: "before" });
    expect(slot.getAttribute("data-editing")).toBeNull();
    await act(async () => {
      slot.click();
    });
    expect(slot.getAttribute("data-editing")).toBe("true");
    expect(editable().getAttribute("contenteditable")).toBe("true");
  });

  it("Enter keeps what was typed and leaves the editor", async () => {
    const slot = await mount({ t: "str", v: "before" });
    await act(async () => {
      slot.click();
    });
    editable().textContent = "after";
    await press("Enter");
    // happy-dom's blur() does not dispatch focusout on a contenteditable div;
    // the slot asked the editor to leave, which is what blur models here.
    await act(async () => {
      editable().dispatchEvent(
        new dom.window.FocusEvent("focusout", { bubbles: true }) as unknown as Event,
      );
    });
    expect(committed).toEqual([{ t: "str", v: "after" }]);
    expect(leaked).toBe(0);
  });

  it("Escape puts the value back", async () => {
    const slot = await mount({ t: "str", v: "before" });
    await act(async () => {
      slot.click();
    });
    editable().textContent = "typed";
    await press("Escape");
    expect(editable().textContent).toBe("before");
    await act(async () => {
      editable().dispatchEvent(
        new dom.window.FocusEvent("focusout", { bubbles: true }) as unknown as Event,
      );
    });
    expect(committed).toEqual([]);
    expect(leaked).toBe(0);
  });

  it("a modified key at rest is the app's, not the slot's", async () => {
    await mount({ t: "str", v: "before" });
    await act(async () => {
      editable().dispatchEvent(
        new dom.window.KeyboardEvent("keydown", {
          key: "k",
          metaKey: true,
          bubbles: true,
          cancelable: true,
        }) as unknown as Event,
      );
    });
    expect(leaked).toBe(1);
  });
});

describe("ValueSlot follows like a link", () => {
  let dom: InstalledDom;
  let container: HTMLDivElement;
  let root: Root;
  let followed: Array<[FollowTarget, FollowHow]>;

  const nodes: NodeMap = new Map([
    ["n.target", stubOutlineNode({ id: "n.target", text: "Target one" })],
  ]);
  const refContext = fieldContextOf({ schema: schemaOfGraph(nodes), nodes, queries: null });

  beforeAll(() => {
    dom = installDomGlobals();
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterAll(() => {
    delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
    dom.restore();
  });

  beforeEach(() => {
    followed = [];
    container = dom.window.document.createElement("div") as unknown as HTMLDivElement;
    dom.window.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function mountRef() {
    await act(async () => {
      root.render(
        createElement(ValueSlot, {
          value: { t: "ref", v: "n.target" },
          fieldType: "ref",
          fieldId: "f.link",
          context: refContext,
          onCommit: () => undefined,
          onFollow: (target: FollowTarget, how: FollowHow) => followed.push([target, how]),
        }),
      );
    });
    return present(container.querySelector<HTMLElement>('[data-value-slot="ref"]'), "slot");
  }

  function clickOn(el: Element, init: { metaKey?: boolean } = {}) {
    return act(async () => {
      el.dispatchEvent(
        new dom.window.MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          ...init,
        }) as unknown as Event,
      );
    });
  }

  it("a plain click on the target's label follows it, as a [[ref]] pill does", async () => {
    await mountRef();
    const label = present(container.querySelector("[data-kb-ref-id]"), "label");
    await clickOn(label);
    expect(followed).toEqual([[{ kind: "node", id: "n.target" }, "open"]]);
    expect(container.querySelector("input")).toBeNull();
  });

  it("a plain click beside the label edits the value", async () => {
    const slot = await mountRef();
    const row = present(slot.querySelector('[data-node-row="true"]'), "row");
    await clickOn(row);
    expect(followed).toEqual([]);
    expect(container.querySelector("input")).not.toBeNull();
  });

  it("a modifier click anywhere on the value follows it", async () => {
    const slot = await mountRef();
    const row = present(slot.querySelector('[data-node-row="true"]'), "row");
    await clickOn(row, { metaKey: true });
    expect(followed).toEqual([[{ kind: "node", id: "n.target" }, "open"]]);
    expect(container.querySelector("input")).toBeNull();
  });
});

describe("a url value is a link", () => {
  let dom: InstalledDom;
  let container: HTMLDivElement;
  let root: Root;
  let committed: PropValue[];

  beforeAll(() => {
    dom = installDomGlobals();
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterAll(() => {
    delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
    dom.restore();
  });

  beforeEach(() => {
    committed = [];
    container = dom.window.document.createElement("div") as unknown as HTMLDivElement;
    dom.window.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function mountUrl(v: string) {
    await act(async () => {
      root.render(
        createElement(ValueSlot, {
          value: { t: "str", v },
          fieldType: "url",
          fieldId: "f.site",
          context,
          onCommit: (next: PropValue) => committed.push(next),
          onFollow: () => undefined,
        }),
      );
    });
    return present(container.querySelector<HTMLElement>('[data-value-slot="url"]'), "slot");
  }

  const editable = () =>
    present(container.querySelector<HTMLElement>('[data-editable-text="true"]'), "editable");

  async function typeAndLeave(text: string) {
    editable().textContent = text;
    await act(async () => {
      editable().dispatchEvent(
        new dom.window.FocusEvent("focusout", { bubbles: true }) as unknown as Event,
      );
    });
  }

  it("shows a short label on a real anchor, the full url as its title", async () => {
    await mountUrl("https://www.kb.example/docs/");
    const link = present(container.querySelector("a.kb-md-link"), "link");
    expect(link.getAttribute("href")).toBe("https://www.kb.example/docs/");
    expect(link.getAttribute("title")).toBe("https://www.kb.example/docs/");
    expect(link.getAttribute("rel")).toContain("noopener");
    expect(link.textContent).toBe("kb.example/docs");
  });

  it("a click on the link opens it; a click beside it edits the raw url", async () => {
    const slot = await mountUrl("https://kb.example/a");
    await act(async () => {
      present(container.querySelector<HTMLElement>("a.kb-md-link"), "link").click();
    });
    expect(slot.getAttribute("data-editing")).toBeNull();
    await act(async () => {
      editable().click();
    });
    expect(slot.getAttribute("data-editing")).toBe("true");
    expect(container.querySelector("a.kb-md-link")).toBeNull();
    expect(editable().textContent).toBe("https://kb.example/a");
  });

  it("writes a bare host as the link it names", async () => {
    const slot = await mountUrl("");
    await act(async () => {
      slot.click();
    });
    await typeAndLeave("kb.example/x");
    expect(committed).toEqual([{ t: "str", v: "https://kb.example/x" }]);
  });

  it("keeps input that is not a link, marked, instead of dropping it", async () => {
    const slot = await mountUrl("https://kb.example");
    await act(async () => {
      slot.click();
    });
    await typeAndLeave("javascript:alert(1)");
    expect(committed).toEqual([]);
    const shown = editable();
    expect(shown.getAttribute("data-rejected")).toBe("true");
    expect(shown.textContent).toBe("javascript:alert(1)");
    expect(shown.getAttribute("title")).toContain("not a link");
    expect(container.querySelector('[data-mismatch-warning="true"]')).not.toBeNull();

    // Escape while editing puts the stored value back and drops the mark.
    await act(async () => {
      slot.click();
    });
    await act(async () => {
      editable().dispatchEvent(
        new dom.window.KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }) as unknown as Event,
      );
    });
    await act(async () => {
      editable().dispatchEvent(
        new dom.window.FocusEvent("focusout", { bubbles: true }) as unknown as Event,
      );
    });
    expect(editable().getAttribute("data-rejected")).toBeNull();
    expect(committed).toEqual([]);
  });
});

describe("a text value is node text", () => {
  let dom: InstalledDom;
  let container: HTMLDivElement;
  let root: Root;
  let committed: PropValue[];
  let followed: FollowTarget[];

  beforeAll(() => {
    dom = installDomGlobals();
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterAll(() => {
    delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
    dom.restore();
  });

  beforeEach(() => {
    committed = [];
    followed = [];
    container = dom.window.document.createElement("div") as unknown as HTMLDivElement;
    dom.window.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const linkable: NodeMap = new Map([
    ["n.target", stubOutlineNode({ id: "n.target", text: "Target one" })],
  ]);
  const linkContext = fieldContextOf({
    schema: schemaOfGraph(linkable),
    nodes: linkable,
    queries: null,
  });

  async function mountText(v: string, within = context) {
    await act(async () => {
      root.render(
        createElement(ValueSlot, {
          value: { t: "str", v },
          fieldType: "text",
          fieldId: "f.note",
          context: within,
          onCommit: (next: PropValue) => committed.push(next),
          onFollow: (target: FollowTarget) => followed.push(target),
        }),
      );
    });
    return present(container.querySelector<HTMLElement>('[data-value-slot="text"]'), "slot");
  }

  const editable = () =>
    present(container.querySelector<HTMLElement>('[data-editable-text="true"]'), "editable");

  async function key(k: string, init: { shiftKey?: boolean } = {}) {
    await act(async () => {
      editable().dispatchEvent(
        new dom.window.KeyboardEvent("keydown", {
          key: k,
          bubbles: true,
          cancelable: true,
          ...init,
        }) as unknown as Event,
      );
    });
  }

  async function leave() {
    await act(async () => {
      editable().dispatchEvent(
        new dom.window.FocusEvent("focusout", { bubbles: true }) as unknown as Event,
      );
    });
  }

  /** Type `text` at the end of the value, as the browser does: the DOM, the caret, then input. */
  async function typeAtEnd(text: string) {
    await act(async () => {
      const el = editable();
      const doc = dom.window.document;
      el.append(doc.createTextNode(text) as unknown as Node);
      const range = doc.createRange();
      range.selectNodeContents(el as unknown as never);
      range.collapse(false);
      const selection = present(dom.window.getSelection(), "selection");
      selection.removeAllRanges();
      selection.addRange(range);
      el.dispatchEvent(new dom.window.Event("input", { bubbles: true }) as unknown as Event);
    });
  }

  const listbox = () => container.querySelector('[role="listbox"]');

  it("[[ opens the node picker at the caret, and a pick lays a reference into the value", async () => {
    const slot = await mountText("see ", linkContext);
    await act(async () => {
      slot.click();
    });
    await typeAtEnd("[[Targ");
    expect(listbox()?.textContent).toContain("Target one");
    // Enter is the picker's: it picks, and the value is still being edited.
    await key("Enter");
    expect(listbox()).toBeNull();
    expect(slot.getAttribute("data-editing")).toBe("true");
    await leave();
    expect(committed).toEqual([{ t: "str", v: "see [[n.target|Target one]]" }]);
  });

  it("[[ makes a node by the name typed at the pick, and Escape puts back the value alone", async () => {
    syncPagePlugins([outlineUiPlugin]);
    useGraphStore.getState().hydrateFromWire(structuredClone(fixtureGraph.nodes), 1, "fixtures");
    const slot = await mountText("see ", linkContext);
    await act(async () => {
      slot.click();
    });
    await typeAtEnd("[[Alice");
    expect(listbox()?.textContent).toContain("Create “Alice”");
    await key("Enter");
    const alice = present(
      useGraphStore.getState().wireNodes.find((node) => node.text === "Alice"),
      "Alice",
    );
    expect(serializeEditable(editable())).toBe(`see [[${alice.id}|Alice]]`);
    await key("Escape");
    await leave();
    expect(committed).toEqual([]);
    expect(serializeEditable(editable())).toBe("see ");
    expect(outlineNodes().has(alice.id)).toBe(true);
  });

  it("Escape closes the [[ picker and keeps the edit open", async () => {
    const slot = await mountText("", linkContext);
    await act(async () => {
      slot.click();
    });
    await typeAtEnd("[[Targ");
    expect(listbox()).not.toBeNull();
    await key("Escape");
    expect(listbox()).toBeNull();
    expect(slot.getAttribute("data-editing")).toBe("true");
  });

  it("clamps a value longer than its lines at rest, with a toggle to read it whole", async () => {
    // The page measures what it draws; this DOM lays nothing out, so the
    // value says it is taller than its clamp.
    const proto = dom.window.HTMLElement.prototype as unknown as object;
    const was = {
      scroll: Object.getOwnPropertyDescriptor(proto, "scrollHeight"),
      client: Object.getOwnPropertyDescriptor(proto, "clientHeight"),
    };
    Object.defineProperty(proto, "scrollHeight", { configurable: true, get: () => 400 });
    Object.defineProperty(proto, "clientHeight", { configurable: true, get: () => 120 });
    try {
      const slot = await mountText("a long note\n".repeat(40));
      expect(editable().getAttribute("data-clamped")).toBe("true");
      const toggle = present(
        container.querySelector<HTMLElement>('[data-long-value-toggle="true"]'),
        "toggle",
      );
      expect(toggle.textContent).toBe("Show more");
      await act(async () => {
        toggle.click();
      });
      // Read whole, not edited.
      expect(editable().getAttribute("data-clamped")).toBeNull();
      expect(toggle.textContent).toBe("Show less");
      expect(slot.getAttribute("data-editing")).toBeNull();
    } finally {
      for (const [name, descriptor] of [
        ["scrollHeight", was.scroll],
        ["clientHeight", was.client],
      ] as const) {
        if (descriptor === undefined) Reflect.deleteProperty(proto, name);
        else Object.defineProperty(proto, name, descriptor);
      }
    }
  });

  it("a short value has no toggle", async () => {
    await mountText("short");
    expect(container.querySelector('[data-long-value-toggle="true"]')).toBeNull();
  });

  it("renders its inline markdown at rest: formatting and ref pills", async () => {
    await mountText("**bold** and [[n.target|X]]", linkContext);
    expect(editable().querySelector("strong")?.textContent).toBe("bold");
    expect(editable().querySelector("[data-kb-ref-id]")?.getAttribute("data-kb-ref-id")).toBe(
      "n.target",
    );
  });

  it("a click on a ref pill follows it rather than editing", async () => {
    const slot = await mountText("see [[n.target|X]]", linkContext);
    await act(async () => {
      present(container.querySelector<HTMLElement>("[data-kb-ref-id]"), "pill").click();
    });
    expect(followed).toEqual([{ kind: "node", id: "n.target" }]);
    expect(slot.getAttribute("data-editing")).toBeNull();
  });

  it("edits over the same tree, and writes the markdown back byte for byte", async () => {
    const slot = await mountText("a **b** [[n.target|X]]", linkContext);
    await act(async () => {
      slot.click();
    });
    // The editor holds the same inline tree: the pill is still a pill.
    expect(editable().getAttribute("contenteditable")).toBe("true");
    expect(editable().querySelector("[data-kb-ref-id]")).not.toBeNull();
    await leave();
    expect(committed).toEqual([]);
  });

  it("Shift+Enter breaks the line inside the value", async () => {
    const slot = await mountText("one");
    await act(async () => {
      slot.click();
    });
    await key("Enter", { shiftKey: true });
    await leave();
    expect(committed).toEqual([{ t: "str", v: "one\n" }]);
  });
});

describe("a number value reads in the locale", () => {
  let dom: InstalledDom;
  let container: HTMLDivElement;
  let root: Root;
  let committed: PropValue[];

  beforeAll(() => {
    dom = installDomGlobals();
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterAll(() => {
    delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
    dom.restore();
  });

  beforeEach(() => {
    committed = [];
    container = dom.window.document.createElement("div") as unknown as HTMLDivElement;
    dom.window.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function mountNumber(v: number | null) {
    await act(async () => {
      root.render(
        createElement(ValueSlot, {
          value: v === null ? null : { t: "num", v },
          fieldType: "number",
          fieldId: "f.estimate",
          context,
          onCommit: (next: PropValue) => committed.push(next),
          onFollow: () => undefined,
        }),
      );
    });
    return present(container.querySelector<HTMLElement>('[data-value-slot="number"]'), "slot");
  }

  const editable = () =>
    present(container.querySelector<HTMLElement>('[data-editable-text="true"]'), "editable");

  async function typeAndLeave(text: string) {
    editable().textContent = text;
    await act(async () => {
      editable().dispatchEvent(
        new dom.window.FocusEvent("focusout", { bubbles: true }) as unknown as Event,
      );
    });
  }

  it("shows the number grouped, and edits it ungrouped", async () => {
    const slot = await mountNumber(1234567.5);
    expect(editable().textContent).toBe(formatNumber(1234567.5));
    expect(editable().className).toContain("tabular-nums");
    await act(async () => {
      slot.click();
    });
    expect(editable().textContent).toBe(numberEditText(1234567.5));
  });

  it("reads as empty while it holds no number, and opens on a blank input", async () => {
    const slot = await mountNumber(null);
    expect(editable().textContent).toBe("");
    expect(editable().className).toContain("empty-placeholder");
    await act(async () => {
      slot.click();
    });
    expect(editable().textContent).toBe("");
    await typeAndLeave("7");
    expect(committed).toEqual([{ t: "num", v: 7 }]);
  });

  it("reads typing in the locale's separators, grouping ignored", async () => {
    const slot = await mountNumber(1);
    await act(async () => {
      slot.click();
    });
    await typeAndLeave(formatNumber(12345.5));
    expect(committed).toEqual([{ t: "num", v: 12345.5 }]);
  });

  it("keeps input that is no number, marked, and commits nothing", async () => {
    const slot = await mountNumber(1);
    await act(async () => {
      slot.click();
    });
    await typeAndLeave("12 apples");
    expect(committed).toEqual([]);
    expect(editable().getAttribute("data-rejected")).toBe("true");
    expect(editable().textContent).toBe("12 apples");
  });
});

describe("a secret value is a reference, never a key", () => {
  let dom: InstalledDom;
  let container: HTMLDivElement;
  let root: Root;
  let committed: PropValue[];

  beforeAll(() => {
    dom = installDomGlobals();
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterAll(() => {
    delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
    dom.restore();
  });

  beforeEach(() => {
    committed = [];
    container = dom.window.document.createElement("div") as unknown as HTMLDivElement;
    dom.window.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function mountSecret(v: string) {
    await act(async () => {
      root.render(
        createElement(ValueSlot, {
          value: { t: "str", v },
          fieldType: "secret",
          fieldId: "f.credential",
          context,
          onCommit: (next: PropValue) => committed.push(next),
          onFollow: () => undefined,
        }),
      );
    });
    return present(container.querySelector<HTMLElement>('[data-value-slot="secret"]'), "slot");
  }

  const editable = () =>
    present(container.querySelector<HTMLElement>('[data-editable-text="true"]'), "editable");

  async function typeAndLeave(text: string) {
    editable().textContent = text;
    await act(async () => {
      editable().dispatchEvent(
        new dom.window.FocusEvent("focusout", { bubbles: true }) as unknown as Event,
      );
    });
  }

  it("shows its reference as a code chip", async () => {
    await mountSecret("keychain:kb/openai");
    const chip = present(container.querySelector('[data-secret-ref="true"]'), "chip");
    expect(chip.className).toContain("kb-md-code");
    expect(chip.textContent).toBe("keychain:kb/openai");
  });

  it("never shows a pasted key back, at rest or when edited again", async () => {
    const slot = await mountSecret("env:KB_KEY");
    await act(async () => {
      slot.click();
    });
    await typeAndLeave("sk-live-0123456789");
    expect(committed).toEqual([]);
    expect(editable().getAttribute("data-rejected")).toBe("true");
    expect(container.textContent).not.toContain("sk-live");
    expect(container.querySelector('[data-secret-ref="true"]')).toBeNull();
    await act(async () => {
      slot.click();
    });
    // The next edit starts from the stored reference, not from what was refused.
    expect(editable().textContent).toBe("env:KB_KEY");
    expect(container.textContent).not.toContain("sk-live");
  });
});

describe("a checkbox value", () => {
  let dom: InstalledDom;
  let container: HTMLDivElement;
  let root: Root;
  let committed: PropValue[];

  const boxField = stubOutlineNode({
    id: "f.done",
    text: "done",
    props: { [SYSTEM_IDS.fieldTypeField]: [fieldTypeValue("checkbox")] },
  });
  const boxNodes: NodeMap = new Map([["f.done", boxField]]);
  const boxContext = fieldContextOf({
    schema: schemaOfGraph(boxNodes),
    nodes: boxNodes,
    queries: null,
  });

  beforeAll(() => {
    dom = installDomGlobals();
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterAll(() => {
    delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
    dom.restore();
  });

  beforeEach(() => {
    committed = [];
    container = dom.window.document.createElement("div") as unknown as HTMLDivElement;
    dom.window.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("is a real checkbox the slot toggles", async () => {
    await act(async () => {
      root.render(
        createElement(ValueSlot, {
          value: { t: "bool", v: false },
          fieldType: "checkbox",
          fieldId: "f.done",
          context: boxContext,
          onCommit: (next: PropValue) => committed.push(next),
          onFollow: () => undefined,
        }),
      );
    });
    const box = present(container.querySelector<HTMLElement>('[role="checkbox"]'), "checkbox");
    expect(box.getAttribute("aria-checked")).toBe("false");
    await act(async () => {
      box.click();
    });
    expect(committed).toEqual([{ t: "bool", v: true }]);
    // Beside its box, a press only lands on the value.
    const slot = present(container.querySelector<HTMLElement>("[data-value-slot]"), "slot");
    await act(async () => {
      slot.click();
    });
    expect(committed).toHaveLength(1);
    expect(dom.window.document.activeElement as unknown).toBe(slot);
  });

  it.each([
    ["Space", " "],
    ["Enter", "Enter"],
    ["a press on its box", null],
  ])("keeps the keyboard on the value flipped by %s", async (_name, key) => {
    const landed: number[] = [];
    const field: FieldHandle = {
      holder: "n.task",
      values: [{ t: "bool", v: false }],
      many: false,
      readOnly: false,
      add: () => undefined,
      remove: () => undefined,
      create: () => Promise.resolve(null),
      openPicker: () => undefined,
      addSlot: () => undefined,
      addValue: () => undefined,
      leave: () => undefined,
      claimKeyboard: () => undefined,
      focusSlot: (index) => landed.push(index),
    };
    await act(async () => {
      root.render(
        createElement(
          "div",
          { "data-field-values": "true" },
          createElement(ValueSlot, {
            value: { t: "bool", v: false },
            fieldType: "checkbox",
            fieldId: "f.done",
            context: boxContext,
            field,
            onCommit: (next: PropValue) => committed.push(next),
            onFollow: () => undefined,
          }),
        ),
      );
    });
    const slot = present(container.querySelector<HTMLElement>("[data-value-slot]"), "slot");
    await act(async () => {
      slot.focus();
      if (key === null) slot.querySelector<HTMLElement>('[role="checkbox"]')?.click();
      else
        slot.dispatchEvent(
          new dom.window.KeyboardEvent("keydown", { key, bubbles: true }) as unknown as Event,
        );
    });
    expect(committed).toEqual([{ t: "bool", v: true }]);
    // The value flipped is a new one: the field lands on it once it is drawn.
    expect(landed).toEqual([0]);
  });

  it("holds one value by its type, so its field offers no second one", async () => {
    await act(async () => {
      root.render(
        createElement(FieldValueStack, {
          nodeId: "n.task",
          fieldId: "f.done",
          fieldType: "checkbox",
          values: [{ t: "bool", v: true }],
          context: boxContext,
          readOnly: false,
          onFollow: () => undefined,
        }),
      );
    });
    expect(
      [...container.querySelectorAll("button")].some((b) => b.textContent.trim() === "value"),
    ).toBe(false);
  });
});

describe("an option value is a chip", () => {
  let dom: InstalledDom;
  let container: HTMLDivElement;
  let root: Root;
  let followed: FollowTarget[];

  const ISO = "2026-09-28T00:00:00.000Z";
  const optionWire: WireNode[] = [
    {
      id: "f.status",
      text: "status",
      children: ["opt.todo", "opt.done"],
      props: { [SYSTEM_IDS.fieldTypeField]: [fieldTypeValue("ref")] },
      createdAt: ISO,
      updatedAt: ISO,
    },
    { id: "opt.todo", text: "Todo", children: [], props: {}, createdAt: ISO, updatedAt: ISO },
    {
      id: "opt.done",
      text: "Done",
      children: [],
      props: { [SYSTEM_IDS.colorField]: [{ t: "str", v: "#22c55e" }] },
      createdAt: ISO,
      updatedAt: ISO,
    },
  ];
  // The option set is the field's children, a declaration resolved by query.
  const optionNodes = wireToOutlineMap(optionWire);
  const optionIndex = new GraphIndex(optionWire, { derived: derivedWith({}) });
  const optionQueries = answersOver(optionIndex);
  const optionContext = fieldContextOf({
    schema: schemaOfGraph(optionNodes),
    nodes: optionNodes,
    queries: optionQueries,
  });

  beforeAll(async () => {
    // A picker reads the answers it is handed: the option set is given answered.
    await optionQueries.settle((run) => {
      for (const node of optionNodes.values()) {
        resolveAllowedRefIds(node, optionContext.schema, run);
      }
    });
    dom = installDomGlobals();
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterAll(() => {
    delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
    dom.restore();
  });

  beforeEach(() => {
    followed = [];
    container = dom.window.document.createElement("div") as unknown as HTMLDivElement;
    dom.window.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function mountStack(values: PropValue[]) {
    await act(async () => {
      root.render(
        createElement(FieldValueStack, {
          nodeId: "n.task",
          fieldId: "f.status",
          fieldType: "ref",
          values,
          context: optionContext,
          readOnly: false,
          onFollow: (target: FollowTarget) => followed.push(target),
        }),
      );
    });
  }

  it("draws each option as a chip in its colour, and the chips wrap on one line", async () => {
    await mountStack([
      { t: "ref", v: "opt.done" },
      { t: "ref", v: "opt.todo" },
    ]);
    const stack = present(container.querySelector('[data-field-values="f.status"]'), "stack");
    expect(stack.getAttribute("data-layout")).toBe("inline");
    const chips = [...container.querySelectorAll<HTMLElement>('[data-option-chip="true"]')];
    expect(chips.map((c) => c.textContent)).toEqual(["Done", "Todo"]);
    // Its own colour, else its place among the field's options (the palette's
    // first slot for the field's first child). Read from the markup: the DOM
    // here drops `color-mix` styles it cannot parse.
    const html = renderToStaticMarkup(
      createElement(FieldValueStack, {
        nodeId: "n.task",
        fieldId: "f.status",
        fieldType: "ref",
        values: [
          { t: "ref", v: "opt.done" },
          { t: "ref", v: "opt.todo" },
        ],
        context: optionContext,
        readOnly: false,
        onFollow: () => undefined,
      }),
    );
    expect(html).toContain("#22c55e");
    expect(html).toContain(TAG_PALETTE[0]);
  });

  it("a click on the chip follows it; a click beside it opens the picker", async () => {
    await mountStack([{ t: "ref", v: "opt.done" }]);
    await act(async () => {
      present(container.querySelector<HTMLElement>('[data-option-chip="true"]'), "chip").click();
    });
    expect(followed).toEqual([{ kind: "node", id: "opt.done" }]);
    const slot = present(
      container.querySelector<HTMLElement>('[data-value-slot="option"]'),
      "slot",
    );
    await act(async () => {
      slot.click();
    });
    // The picker keeps the field's own order of its options.
    const offered = [...container.querySelectorAll('[role="option"]')].map((o) => o.textContent);
    expect(offered).toEqual(["Todo", "Done"]);
  });
});

describe("a date value keeps the slot's keys", () => {
  let dom: InstalledDom;
  let container: HTMLDivElement;
  let root: Root;
  let committed: PropValue[];
  let calls: string[];
  let leaked: number;

  beforeAll(() => {
    dom = installDomGlobals();
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterAll(() => {
    delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
    dom.restore();
  });

  beforeEach(() => {
    committed = [];
    calls = [];
    leaked = 0;
    container = dom.window.document.createElement("div") as unknown as HTMLDivElement;
    dom.window.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  /** A many-valued date field holding one date, its editor open. */
  async function editDate(v: string) {
    const field: FieldHandle = {
      holder: "n.task",
      values: [{ t: "str", v }],
      many: true,
      readOnly: false,
      add: () => undefined,
      remove: () => undefined,
      create: () => Promise.resolve(null),
      openPicker: () => undefined,
      addSlot: () => calls.push("addSlot"),
      addValue: () => calls.push("addValue"),
      leave: (to) => calls.push(`leave:${to}`),
      claimKeyboard: () => undefined,
      focusSlot: () => undefined,
    };
    await act(async () => {
      root.render(
        createElement(
          "div",
          { onKeyDown: () => (leaked += 1) },
          createElement(ValueSlot, {
            value: { t: "str", v },
            fieldType: "date",
            fieldId: "f.due",
            context,
            field,
            onCommit: (next: PropValue) => committed.push(next),
            onFollow: () => undefined,
          }),
        ),
      );
    });
    const slot = present(container.querySelector<HTMLElement>("[data-value-slot]"), "slot");
    await act(async () => {
      slot.click();
    });
    return present(container.querySelector<HTMLInputElement>('input[aria-label="Date"]'), "input");
  }

  async function press(input: HTMLInputElement, key: string, shiftKey = false) {
    await act(async () => {
      input.setSelectionRange(input.value.length, input.value.length);
      input.dispatchEvent(
        new dom.window.KeyboardEvent("keydown", {
          key,
          shiftKey,
          bubbles: true,
          cancelable: true,
        }) as unknown as Event,
      );
    });
  }

  it("Enter at the end of the date sets it and opens the next value", async () => {
    const input = await editDate("2026-10-01");
    await press(input, "ArrowDown");
    await press(input, "Enter");
    expect(committed).toEqual([{ t: "str", v: "2026-10-02" }]);
    expect(calls).toEqual(["addSlot"]);
    expect(leaked).toBe(0);
  });

  it("Tab from the last value is the page's, and leaving sets the date", async () => {
    const input = await editDate("2026-10-01");
    await press(input, "ArrowDown");
    const tab = new dom.window.KeyboardEvent("keydown", {
      key: "Tab",
      bubbles: true,
      cancelable: true,
    });
    await act(async () => {
      input.dispatchEvent(tab as unknown as Event);
    });
    expect(tab.defaultPrevented).toBe(false);
    // The browser moves the focus on, which happy-dom does not.
    await act(async () => input.blur());
    expect(committed).toEqual([{ t: "str", v: "2026-10-02" }]);
    expect(calls).toEqual([]);
  });

  it("Enter on a text that is no date keeps the keyboard on the value", async () => {
    const input = await editDate("2026-10-01");
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")?.set?.call(
        input,
        "zzz",
      );
      input.dispatchEvent(new dom.window.Event("input", { bubbles: true }) as unknown as Event);
    });
    await press(input, "Enter");
    expect(committed).toEqual([]);
    expect(calls).toEqual([]);
    expect(dom.window.document.activeElement).toBe(
      container.querySelector<HTMLElement>("[data-value-slot]"),
    );
  });

  it("a day pressed in the calendar keeps the keyboard on the value", async () => {
    await editDate("2026-10-01");
    const day = present(
      container.querySelector<HTMLElement>('[data-date="2026-10-05"]'),
      "the day's button",
    );
    await act(async () => day.click());
    expect(committed).toEqual([{ t: "str", v: "2026-10-05" }]);
    expect(dom.window.document.activeElement).toBe(
      container.querySelector<HTMLElement>("[data-value-slot]"),
    );
  });

  it("Escape leaves without setting, and no key reaches the outline behind", async () => {
    const input = await editDate("2026-10-01");
    await press(input, "ArrowDown");
    await press(input, "a");
    await press(input, "Escape");
    expect(committed).toEqual([]);
    expect(container.querySelector('input[aria-label="Date"]')).toBeNull();
    expect(leaked).toBe(0);
  });
});

/** The words the toasts shown hold. */
const held = () => useUiStore.getState().toasts.map((toast) => toast.action?.holds);

describe("a value taken off the page while it is written", () => {
  let dom: InstalledDom;
  let container: HTMLDivElement;
  let root: Root;

  beforeAll(() => {
    dom = installDomGlobals();
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterAll(() => {
    delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
    dom.restore();
  });

  beforeEach(() => {
    useUiStore.setState({ toasts: [] });
    container = dom.window.document.createElement("div") as unknown as HTMLDivElement;
    dom.window.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const field: FieldHandle = {
    holder: "n.task",
    values: [],
    many: false,
    readOnly: false,
    add: () => undefined,
    remove: () => undefined,
    create: () => Promise.resolve(null),
    openPicker: () => undefined,
    addSlot: () => undefined,
    addValue: () => undefined,
    leave: () => undefined,
    claimKeyboard: () => undefined,
    focusSlot: () => undefined,
  };

  /** Take the slot off the page, as its node deleted, or its value set, by somebody else does. */
  const takeAway = () => act(async () => root.render(null));

  /** Open the value `value` of a `fieldType` field. */
  async function open(fieldType: FieldType, value: PropValue) {
    await act(async () => {
      root.render(
        createElement(ValueSlot, {
          value,
          fieldType,
          fieldId: "f.value",
          context,
          field,
          onCommit: () => root.render(null),
          onFollow: () => undefined,
        }),
      );
    });
    const slot = present(container.querySelector<HTMLElement>("[data-value-slot]"), "slot");
    await act(async () => slot.click());
  }

  /** Type `text` over the value `value` of a `fieldType` field, and leave it open. */
  async function write(fieldType: FieldType, text: string, value: PropValue = { t: "str", v: "" }) {
    await open(fieldType, value);
    const editor = present(container.querySelector<HTMLElement>(".editable"), "editor");
    editor.textContent = text;
    return editor;
  }

  it.each([
    ["text", "a long note"],
    ["url", "https://example.com/a"],
    ["number", "41"],
  ] as const)("leaves the words typed in a %s with a toast", async (fieldType, words) => {
    await write(fieldType, words, fieldType === "number" ? { t: "num", v: 4 } : undefined);
    await takeAway();
    expect(held()).toEqual([{ of: "n.task", what: "Value", text: words }]);
  });

  it("leaves a date being picked with one too", async () => {
    await open("date", { t: "str", v: "2026-10-01" });
    const input = present(container.querySelector('input[aria-label="Date"]'), "input");
    const down = new dom.window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true });
    await act(async () => void input.dispatchEvent(down as unknown as Event));
    await takeAway();
    expect(held()).toEqual([{ of: "n.task", what: "Value", text: "2026-10-02" }]);
  });

  it("never holds what was typed in a secret, nor an edit with nothing in it", async () => {
    await write("secret", "sk-live-0123456789");
    await takeAway();
    await write("text", "");
    await takeAway();
    expect(held()).toEqual([]);
  });

  it("holds nothing once the edit was kept, though keeping it draws the value anew", async () => {
    const editor = await write("text", "kept");
    await act(async () => {
      editor.dispatchEvent(
        new dom.window.FocusEvent("focusout", { bubbles: true }) as unknown as Event,
      );
    });
    expect(container.querySelector("[data-value-slot]")).toBeNull();
    expect(held()).toEqual([]);
  });
});
