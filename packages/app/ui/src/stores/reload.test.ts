import { Window } from "happy-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EMPTY_EDITOR, type PageEditor } from "@kb/ui-sdk";
import { fixtureGraph } from "@/api/fixture-graph";
import { browserReplica } from "@/session/runtime";
import { useGraphStore } from "@/stores/graph.store";
import { providePageEditor } from "@/stores/page-editor";
import { useWorkspaceStore } from "@/stores/workspace.store";
import { useUiStore } from "@/stores/ui.store";
import { carryPage, idleNow, onReachable, restoreCarried, whenIdle } from "./reload";

/** A tab's session storage, kept across the reload. */
function storage() {
  const kept = new Map<string, string>();
  return {
    kept,
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  };
}

/** A pane's scroll region, `height` tall inside, scrolled to `top`. */
function region(dom: Window, height: number, top = 0): HTMLElement {
  const main = dom.document.createElement("main");
  main.setAttribute("data-main-region", "scroll");
  Object.defineProperty(main, "scrollHeight", { configurable: true, value: height });
  Object.defineProperty(main, "clientHeight", { configurable: true, value: 100 });
  main.scrollTop = top;
  dom.document.body.append(main);
  return main as unknown as HTMLElement;
}

/** A pane's body, placed in the page (`usePaneBodies`). */
function pane(dom: Window, id: string): void {
  const body = dom.document.createElement("div");
  body.dataset.pane = id;
  dom.document.body.append(body);
}

/** This page's workspace: one pane per id, side by side. */
function workspace(...ids: string[]): void {
  const [first] = ids;
  useWorkspaceStore.setState({
    layout:
      ids.length === 1
        ? { tabs: [{ id: first ?? "main", path: "/" }] }
        : { split: "row", children: ids.map((id) => ({ tabs: [{ id, path: "/" }] })) },
    focused: first ?? "main",
  });
}

/** A server's answer to whether it is there. */
const answered = (status: number) => Promise.resolve({ status });

describe("the page a reload leaves and the one it lands on", () => {
  let dom: Window;
  /** The page's pending frames, which end with it as a tab's do. */
  const frames = new Set<ReturnType<typeof setTimeout>>();
  const activated: Array<[string, number | undefined, string | undefined]> = [];
  const editor = (active: { nodeId: string; instanceKey: string } | null): PageEditor => ({
    ...EMPTY_EDITOR,
    getState: () => ({
      ...EMPTY_EDITOR.getState(),
      activeNodeId: active?.nodeId ?? null,
      activeInstanceKey: active?.instanceKey ?? null,
      activateNode: (nodeId, at, instanceKey) => void activated.push([nodeId, at, instanceKey]),
    }),
  });

  beforeEach(() => {
    dom = new Window();
    activated.length = 0;
    vi.stubGlobal("document", dom.document);
    vi.stubGlobal("window", dom);
    vi.stubGlobal("HTMLElement", dom.HTMLElement);
    vi.stubGlobal("HTMLInputElement", dom.HTMLInputElement);
    vi.stubGlobal("HTMLTextAreaElement", dom.HTMLTextAreaElement);
    vi.stubGlobal("requestAnimationFrame", (step: () => void) => {
      const frame = setTimeout(() => {
        frames.delete(frame);
        step();
      }, 0);
      frames.add(frame);
    });
    useGraphStore.getState().hydrateFromWire(structuredClone(fixtureGraph.nodes), 1, "api");
    useUiStore.getState().setWsStatus("open");
  });
  afterEach(() => {
    for (const frame of frames) clearTimeout(frame);
    frames.clear();
    providePageEditor(EMPTY_EDITOR);
    useUiStore.getState().setWsStatus("idle");
    vi.unstubAllGlobals();
  });

  it("is idle only with no unconfirmed write and no draft open in a field", () => {
    expect(idleNow()).toBe(true);

    const hold = browserReplica()?.hold(["n.root-a"]);
    expect(idleNow()).toBe(false);
    if (hold) browserReplica()?.drop(hold);
    expect(idleNow()).toBe(true);

    const search = dom.document.createElement("input");
    dom.document.body.append(search);
    search.focus();
    expect(idleNow()).toBe(false);

    // A row's text is written as it is typed: editing one is no draft.
    const row = dom.document.createElement("div");
    row.className = "kb-text";
    row.contentEditable = "true";
    dom.document.body.append(row);
    row.focus();
    expect(idleNow()).toBe(true);
  });

  it("is idle only while the server is there to load the page again", async () => {
    const asked: string[] = [];
    let answer = () => answered(502);
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      asked.push(`${init.method} ${url}`);
      return answer();
    });
    vi.useFakeTimers();
    try {
      useUiStore.getState().setWsStatus("closed");
      expect(idleNow()).toBe(false);
      let idle = false;
      const waited = (async () => {
        await whenIdle();
        idle = true;
      })();
      await vi.advanceTimersByTimeAsync(5000);
      // A closed socket is answer enough: nothing is asked of a server that is away.
      expect([idle, asked]).toEqual([false, []]);

      // Connected, but the page's document is not there yet: a gateway's answer is none.
      useUiStore.getState().setWsStatus("open");
      await vi.advanceTimersByTimeAsync(800);
      expect(idle).toBe(false);
      expect(new Set(asked)).toEqual(new Set(["HEAD /"]));

      // An edit made while the server was being asked keeps the page.
      const held: Array<ReturnType<NonNullable<ReturnType<typeof browserReplica>>["hold"]>> = [];
      answer = () => {
        const hold = browserReplica()?.hold(["n.root-a"]);
        if (hold !== undefined && held.length === 0) held.push(hold);
        return answered(200);
      };
      await vi.advanceTimersByTimeAsync(400);
      expect(held).toHaveLength(1);
      expect(idle).toBe(false);

      answer = () => answered(200);
      for (const hold of held) browserReplica()?.drop(hold);
      await vi.advanceTimersByTimeAsync(400);
      expect(idle).toBe(true);
      await waited;
    } finally {
      vi.useRealTimers();
    }
  });

  it("tells a waiting view when the live socket opens, and soon when it is open already", () => {
    vi.useFakeTimers();
    try {
      let told = 0;
      useUiStore.getState().setWsStatus("closed");
      const stop = onReachable(() => void told++);
      vi.advanceTimersByTime(5000);
      expect(told).toBe(0);
      useUiStore.getState().setWsStatus("open");
      expect(told).toBe(1);
      stop();
      const again = onReachable(() => void told++);
      expect(told).toBe(1);
      vi.advanceTimersByTime(1000);
      expect(told).toBe(2);
      again();
      const left = onReachable(() => void told++);
      left();
      vi.advanceTimersByTime(5000);
      expect(told).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("comes back scrolled where each pane was, with the caret where it was", async () => {
    const tab = storage();
    region(dom, 2000, 640);
    region(dom, 900, 120);
    const row = dom.document.createElement("div");
    row.className = "kb-text";
    row.contentEditable = "true";
    row.textContent = "Ship kb ui shell";
    dom.document.body.append(row);
    row.focus();
    providePageEditor(editor({ nodeId: "n.root-a", instanceKey: "tree/n.root-a" }));
    carryPage(tab);

    // The next page: the panes are drawn empty first, their rows a moment later.
    dom = new Window();
    vi.stubGlobal("document", dom.document);
    workspace("main");
    pane(dom, "main");
    const first = region(dom, 0);
    const second = region(dom, 900);
    restoreCarried(tab);
    expect(tab.kept.size).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(second.scrollTop).toBe(120);
    expect(first.scrollTop).toBe(0);
    expect(activated).toEqual([]);

    Object.defineProperty(first, "scrollHeight", { configurable: true, value: 2000 });
    const drawn = dom.document.createElement("div");
    drawn.setAttribute("data-instance-key", "tree/n.root-a");
    dom.document.body.append(drawn);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(first.scrollTop).toBe(640);
    expect(activated).toEqual([["n.root-a", 0, "tree/n.root-a"]]);
  });

  it("puts the caret back only once every pane of this page is placed", async () => {
    const tab = storage();
    const row = dom.document.createElement("div");
    row.className = "kb-text";
    row.contentEditable = "true";
    dom.document.body.append(row);
    row.focus();
    providePageEditor(editor({ nodeId: "n.root-a", instanceKey: "tree/n.root-a" }));
    carryPage(tab);

    // The next page has two panes. It places the focused one first, rows and
    // all, then moves it into the layout of two: a caret placed before that
    // move would be lost with it.
    dom = new Window();
    vi.stubGlobal("document", dom.document);
    workspace("main", "beside");
    pane(dom, "main");
    const drawn = dom.document.createElement("div");
    drawn.setAttribute("data-instance-key", "tree/n.root-a");
    dom.document.body.append(drawn);
    restoreCarried(tab);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(activated).toEqual([]);

    pane(dom, "beside");
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(activated).toEqual([["n.root-a", 0, "tree/n.root-a"]]);
  });

  it("puts the caret back on a page with fewer panes than the one it left", async () => {
    const tab = storage();
    region(dom, 900);
    region(dom, 900);
    const row = dom.document.createElement("div");
    row.className = "kb-text";
    row.contentEditable = "true";
    dom.document.body.append(row);
    row.focus();
    providePageEditor(editor({ nodeId: "n.root-a", instanceKey: "tree/n.root-a" }));
    carryPage(tab);

    // Another tab kept a layout of one meanwhile: this page has one pane.
    dom = new Window();
    vi.stubGlobal("document", dom.document);
    workspace("main");
    pane(dom, "main");
    region(dom, 900);
    const drawn = dom.document.createElement("div");
    drawn.setAttribute("data-instance-key", "tree/n.root-a");
    dom.document.body.append(drawn);
    restoreCarried(tab);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(activated).toEqual([["n.root-a", 0, "tree/n.root-a"]]);
  });
});
