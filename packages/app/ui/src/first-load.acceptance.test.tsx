/**
 * A page whose first load of the graph did not come (DESIGN-UI.md → Delivery,
 * "A page holds kb's graph, or it has not loaded"): it shows nothing that is
 * not kb's, says why, and opens by itself once kb is back.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Window } from "happy-dom";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { WIRE_PROTOCOL, type GraphSnapshot } from "@kb/contracts";
import { FakeWsSocket } from "@/test-support/ws";
import { until } from "@/test-support/until";

const { App } = await import("@/components/App");
const { setFetchGraphSnapshot } = await import("@/api/graph");
const { Unreached } = await import("@/api/reach");
const { setPostAction } = await import("@/api/action");
const { invokeLocal } = await import("@/session/runtime");
const { useUiStore } = await import("@/stores/ui.store");
const { resetOutlineStore } = await import("@/test-support/outline-store");

const ISO = "2026-12-25T00:00:00.000Z";
const SNAPSHOT: GraphSnapshot = {
  rev: 1,
  nodes: [{ id: "n.a", text: "a note", props: {}, children: [], createdAt: ISO, updatedAt: ISO }],
};

/** The server: what it answers a load of the graph, and the sockets asked of it. */
const server = {
  graph: (): Promise<GraphSnapshot> => Promise.resolve(SNAPSHOT),
  sockets: [] as FakeWsSocket[],
  accept(): void {
    const socket = this.sockets.at(-1);
    socket?.accept();
    socket?.deliver({ op: "hello", rev: 1, protocol: WIRE_PROTOCOL });
  },
};

describe("a first load that fails (acceptance)", () => {
  let dom: Window;
  let container: HTMLDivElement;
  let root: Root;

  beforeAll(() => {
    dom = new Window({ url: "http://localhost/" });
    const g = globalThis as Record<string, unknown>;
    g.window = dom;
    g.document = dom.document;
    g.HTMLElement = dom.HTMLElement;
    g.KeyboardEvent = dom.KeyboardEvent;
    g.MouseEvent = dom.MouseEvent;
    g.PointerEvent = dom.MouseEvent;
    g.Node = dom.Node;
    g.CSS = { escape: (s: string) => s };
    g.IS_REACT_ACT_ENVIRONMENT = true;
    g.getComputedStyle = dom.getComputedStyle.bind(dom);
    g.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    g.ResizeObserver = class {
      observe(): void {}
      disconnect(): void {}
    };
    g.WebSocket = class extends FakeWsSocket {
      constructor() {
        super();
        server.sockets.push(this);
      }
    };
    setFetchGraphSnapshot(() => server.graph());
    setPostAction(({ id }) =>
      Promise.resolve({ status: "failed", id, code: "internal", message: "none", rev: 1 }),
    );
  });

  afterAll(() => {
    setFetchGraphSnapshot(null);
    setPostAction(null);
  });

  beforeEach(() => {
    resetOutlineStore();
    dom.history.pushState({}, "", "/node/n.a");
    container = dom.document.createElement("div") as unknown as HTMLDivElement;
    dom.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const page = () => container.querySelector("#kb-main")?.textContent ?? "";
  const open = () => act(async () => root.render(<App />));

  it("says kb is not reachable, and opens by itself when the socket does", async () => {
    server.graph = () => Promise.reject(new Unreached("offline"));
    await open();
    await until(() => page().includes("kb is not reachable"));
    expect(page()).toContain("This page opens when kb is back.");
    // Nothing is known to be missing, or to be empty, until the graph is here.
    expect(container.querySelector("[data-not-found]")).toBeNull();
    expect(container.textContent).not.toContain("Nodes you open show here");
    const { setGlobalPaletteOpen } = useUiStore.getState();
    act(() => setGlobalPaletteOpen(true, "a note"));
    expect(dom.document.body.textContent).toContain("This page has not loaded kb yet");
    expect(dom.document.body.textContent).not.toContain("No node has");
    act(() => setGlobalPaletteOpen(false));
    // Nothing stands in for the graph, so what is written has nowhere to go, and is told.
    expect(await invokeLocal({ id: "node.add", input: { text: "lost?" } })).toMatchObject({
      status: "failed",
      message: "This page has not loaded kb yet. Try again when it has.",
    });

    server.graph = () => Promise.resolve(SNAPSHOT);
    await act(async () => server.accept());
    await until(() => page().includes("a note"));
    expect(page()).not.toContain("kb is not reachable");
  });

  it("asks what was committed after a graph that came over an open socket", async () => {
    // The socket of the page before is open still: its hello came long ago.
    await open();
    await until(() => page().includes("a note"));
    expect(server.sockets.at(-1)?.sent.map((frame) => JSON.parse(frame) as unknown)).toContainEqual(
      { op: "since", rev: 1 },
    );
  });

  it("gives a load kb refused its own words, and waits for the person", async () => {
    server.graph = () => Promise.reject(new Error("GET /api/graph → 500"));
    await open();
    await until(() => page().includes("GET /api/graph → 500"));
    expect(page()).toContain("Couldn’t load your workspace");

    server.graph = () => Promise.resolve(SNAPSHOT);
    const again = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Try again",
    );
    await act(async () => again?.click());
    await until(() => page().includes("a note"));
  });
});
