/**
 * The rows a page's sections draw follow its own to the keyboard
 * (DESIGN-UI.md → Outline editor, "The rows under a page's rows"): `↓` from
 * the last row goes on into them, headings and "Show more" among them, and
 * `↑` comes back, `→` and `←` fold a heading or a row, Enter opens a row, and
 * no row is a Tab stop until the keyboard is on it.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bundledSeed } from "@kb/bundled";
import type { WireNode } from "@kb/contracts";
import { isQueryNode, present, SYSTEM_IDS } from "@kb/model";
import { OutlineColumn, useOutlineStore } from "@kb/outline-ui";
import { installDomGlobals, type InstalledDom } from "@kb/ui-test-kit";
import { syncUiPlugins } from "@kb/ui-sdk";
import { useGraphStore } from "@/stores/graph.store";
import { outlineUiPlugin } from "@/test-support/outline-plugin";
import { resetOutlineStore } from "@/test-support/outline-store";
import { syncPagePlugins } from "@/test-support/page-plugins";
import { WAIT_MS } from "@/test-support/until";

const ISO = "2026-08-08T05:00:00.000Z";

function wire(id: string, text: string, children: string[] = [], type?: string): WireNode {
  const props: WireNode["props"] =
    type === undefined ? {} : { [SYSTEM_IDS.typeField]: [{ t: "ref", v: type }] };
  return { id, text, props, children, createdAt: ISO, updatedAt: ISO };
}

const GRAPH = [
  ...bundledSeed(ISO).filter((node) => !isQueryNode(node)),
  wire("n.spec", "Write spec", ["n.first", "n.last"]),
  wire("n.first", "The first row"),
  wire("n.last", "The last row"),
  wire("n.place", "Notes", ["n.one", "n.two"]),
  wire("n.one", "One about [[n.spec|spec]]", ["n.one.a"]),
  wire("n.one.a", "Under one"),
  wire("n.two", "Two about [[n.spec|spec]]"),
  wire("t.job", "job", [], SYSTEM_IDS.tag),
  wire("n.job", "A job", [], "t.job"),
  wire("n.often", "Often named", ["n.often.a"]),
  wire("n.often.a", "Its one row"),
  wire(
    "n.places",
    "Places",
    Array.from({ length: 9 }, (_, i) => `n.place.${i}`),
  ),
  ...Array.from({ length: 9 }, (_, i) => wire(`n.place.${i}`, `Place ${i} of [[n.often|often]]`)),
];

/** The node whose row has the focus, or the words of the button that has; "page" when the page itself does. */
const at = () => {
  const focused = document.activeElement;
  if (focused?.hasAttribute("data-page-keyboard") === true) return "page";
  if (focused?.hasAttribute("data-section-button") === true) return focused.textContent;
  return focused?.getAttribute("data-node-id") ?? null;
};
const press = (key: string) =>
  act(async () => {
    const init = { key, bubbles: true, cancelable: true };
    document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", init));
  });

/** Where each of `presses` of the down arrow leaves the keyboard. */
async function downward(presses: number): Promise<(string | null)[]> {
  const walked: (string | null)[] = [];
  while (walked.length < presses) {
    await press("ArrowDown");
    walked.push(at());
  }
  return walked;
}

/** The keyboard on the page's last row, selected. */
const onLastRow = () =>
  act(async () => {
    const last = present(useOutlineStore.getState().getVisibleInstances().at(-1), "a row");
    useOutlineStore.getState().selectNode(last.nodeId, last.instanceKey);
  });

const settled = (assertion: () => void) =>
  vi.waitFor(
    async () => {
      await act(async () => {});
      assertion();
    },
    { timeout: WAIT_MS },
  );

describe("the rows under a page's rows", () => {
  let dom: InstalledDom;
  let container: HTMLDivElement;
  let root: Root;

  beforeAll(() => {
    syncPagePlugins([outlineUiPlugin]);
    dom = installDomGlobals();
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  });
  afterAll(() => {
    delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
    dom.restore();
    syncUiPlugins([]);
  });
  beforeEach(() => {
    resetOutlineStore();
    container = dom.window.document.createElement("div") as unknown as HTMLDivElement;
    dom.window.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const sections = () =>
    present(container.querySelector<HTMLElement>("[data-page-sections]"), "the sections");
  const links = () => [...sections().querySelectorAll<HTMLElement>("[role='link'][data-node-row]")];
  const heading = (name: string) =>
    present(
      [...sections().querySelectorAll<HTMLButtonElement>("h2 button")].find((button) =>
        button.textContent.startsWith(name),
      ),
      name,
    );

  async function draw(nodeId: string, rows: number) {
    await act(async () => {
      useGraphStore.getState().hydrateFromWire(GRAPH, 1, "fixtures");
      useGraphStore.getState().zoomTo(nodeId);
      root.render(<OutlineColumn />);
    });
    if (rows > 0) return settled(() => expect(links()).toHaveLength(rows));
    await settled(() => expect(heading("References")).toBeDefined());
    return act(async () => heading("References").click());
  }

  it("follow the page's last row, in the order they are drawn, and lead back to it", async () => {
    await draw("n.spec", 0);
    await onLastRow();
    expect(at()).toBe("n.last");
    const walked = await downward(6);
    // The last stays where it is: nothing follows it.
    expect(walked).toEqual([
      expect.stringMatching(/^References/u),
      expect.stringMatching(/^Mentioned in/u),
      "n.place",
      "n.one",
      "n.two",
      "n.two",
    ]);
    expect(useOutlineStore.getState().selectedNodeId).toBeNull();
    for (const _ of walked.slice(0, 5)) await press("ArrowUp");
    expect(at()).toBe("n.last");
    expect(useOutlineStore.getState().selectedNodeId).toBe("n.last");
  });

  it("are found from the last row while the section is closed, and not by a caret in its text", async () => {
    await draw("n.spec", 0);
    await act(async () => heading("References").click());
    expect(links()).toHaveLength(0);
    await act(async () => useOutlineStore.getState().activateNode("n.last", "end"));
    await press("ArrowDown");
    expect(useOutlineStore.getState().activeNodeId).toBe("n.last");
    await press("Escape");
    await press("ArrowDown");
    expect(document.activeElement).toBe(heading("References"));
    expect(useOutlineStore.getState().activeNodeId).toBeNull();
    await press("ArrowRight");
    expect(links().length).toBeGreaterThan(0);
    await press("ArrowLeft");
    expect(links()).toHaveLength(0);
  });

  it('go on at the first row "Show more" shows', async () => {
    await draw("n.often", 0);
    const shown = links().length;
    const more = present(sections().querySelector<HTMLElement>("[data-show-more]"), "Show more");
    await act(async () => more.focus());
    // A press by key is a click with no pointer.
    await act(async () => more.click());
    expect(links().length).toBeGreaterThan(shown);
    expect(document.activeElement).toBe(links()[shown]);
  });

  it("open and close by the arrows, and what is opened is walked as an outline's rows", async () => {
    await draw("n.spec", 0);
    await act(async () => present(links()[1], "n.one").focus());
    await press("ArrowRight");
    expect(document.activeElement?.getAttribute("aria-expanded")).toBe("true");
    await press("ArrowDown");
    expect([at(), useOutlineStore.getState().selectedNodeId]).toEqual(["n.one.a", "n.one.a"]);
    await press("ArrowDown");
    expect([at(), useOutlineStore.getState().selectedNodeId]).toEqual(["n.two", null]);
    await press("ArrowUp");
    await press("ArrowUp");
    expect(at()).toBe("n.one");
    await press("ArrowLeft");
    expect(document.activeElement?.getAttribute("aria-expanded")).toBe("false");
    await press("ArrowDown");
    expect(at()).toBe("n.two");
  });

  it("are reached from the page when it has no row, and Enter opens one", async () => {
    await draw("t.job", 1);
    await act(async () => container.querySelector<HTMLElement>("[data-page-keyboard]")?.focus());
    expect(at()).toBe("page");
    expect((await downward(9)).at(-1)).toBe("n.job");
    // Back up past the headings above it, to the page.
    for (let up = 0; up < 9 && at() !== "page"; up++) await press("ArrowUp");
    expect(at()).toBe("page");
    await downward(9);
    await press("Enter");
    expect(useGraphStore.getState().rootNodeId).toBe("n.job");
  });

  it("follow a section's heading, and Escape leaves them for the page", async () => {
    await draw("n.spec", 0);
    await act(async () => heading("Mentioned in").focus());
    await press("ArrowDown");
    expect(at()).toBe("n.place");
    await press("Escape");
    expect(at()).toBe("page");
  });

  it("are no Tab stop until the keyboard is on one, and then with what it draws", async () => {
    await draw("n.spec", 0);
    const stops = () =>
      links().filter(
        (row) =>
          row.tabIndex >= 0 ||
          [...row.querySelectorAll<HTMLElement>("button, a[href]")].some((el) => el.tabIndex >= 0),
      );
    expect(stops()).toEqual([]);
    const one = present(links()[1], "n.one");
    await act(async () => one.focus());
    expect(stops()).toEqual([one]);
    expect(present(one.querySelector<HTMLElement>("a[href]"), "its link").tabIndex).toBe(0);
  });

  it("say what they are: a link that opens a node, and a tree of what one opens in place", async () => {
    await draw("n.spec", 0);
    await act(async () => present(links()[1], "n.one").focus());
    await press("ArrowRight");
    const items = [...sections().querySelectorAll("[role='treeitem']")];
    expect(items).toHaveLength(1);
    expect(items.every((item) => item.closest("[role='tree']") !== null)).toBe(true);
    expect(links().map((row) => row.getAttribute("aria-level"))).toEqual([null, null, null]);
  });
});
