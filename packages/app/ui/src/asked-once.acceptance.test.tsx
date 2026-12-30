/**
 * What a load asks its server for once (DESIGN-UI.md → Delivery, "Asked
 * early, and once"): the manifest, and the migrations its families declare.
 * Each is asked for again only when the server stands at another manifest,
 * which the page hears of on its socket, so one that moved between the
 * page's read and its socket's opening still arrives. What failed while kb
 * was away is the exception: it is asked for again when kb is back.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Window } from "happy-dom";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { extensionRow, WIRE_PROTOCOL, type GraphSnapshot } from "@kb/contracts";
import { FakeWsSocket } from "@/test-support/ws";
import { until } from "@/test-support/until";

const { App } = await import("@/components/App");
const { setFetchGraphSnapshot } = await import("@/api/graph");
const { setPostAction } = await import("@/api/action");
const { Unreached } = await import("@/api/reach");
const { createLiveClient } = await import("@/api/live");
const { servedManifest } = await import("@/lib/manifest");
const { useMigrationsStore } = await import("@/stores/migrations.store");
const { resetOutlineStore } = await import("@/test-support/outline-store");

const ISO = "2026-12-25T00:00:00.000Z";
const SNAPSHOT: GraphSnapshot = {
  rev: 1,
  nodes: [{ id: "n.a", text: "a note", props: {}, children: [], createdAt: ISO, updatedAt: ISO }],
};
const row = (name: string, loaded: boolean) =>
  extensionRow({ name, label: name }, { source: "fixture", origin: { kind: "own" } }, loaded);

/** A server that stands at a manifest, and says which on a socket and in every answer. */
class Server {
  asked: string[] = [];
  /** What each action was last asked with. */
  readonly inputs = new Map<string, unknown>();
  /** What each of these is asked does not arrive. */
  lost: readonly string[] = [];
  families = ["first"];
  /** The families it also reports, whose browser halves the page loads. */
  loaded: readonly string[] = [];
  manifest = "server.0";
  socket = new FakeWsSocket();
  private readonly names: boolean;

  constructor(names = true) {
    this.names = names;
  }

  times(id: string): number {
    return this.asked.filter((asked) => asked === id).length;
  }

  /** The families it loaded change, and with them its manifest's name. */
  compose(families: string[], manifest: string): void {
    this.families = families;
    this.manifest = manifest;
  }

  private at(): { manifest?: string } {
    return this.names ? { manifest: this.manifest } : {};
  }

  hello(): void {
    this.socket.accept();
    this.socket.deliver({ op: "hello", rev: 1, protocol: WIRE_PROTOCOL, ...this.at() });
  }

  announce(): void {
    this.socket.deliver({ op: "manifest-changed", ...this.at() });
  }

  answer({ id, input }: { id: string; input?: unknown }): Promise<unknown> {
    this.asked.push(id);
    this.inputs.set(id, input);
    if (this.lost.includes(id)) return Promise.reject(new Unreached("lost"));
    const outputs: Readonly<Record<string, unknown>> = {
      "kb.manifest": {
        actions: [],
        views: [],
        extensions: [
          ...this.families.map((name) => row(name, false)),
          ...this.loaded.map((name) => row(name, true)),
        ],
      },
      "migration.list": { migrations: [] },
      "extension.list": { extensions: [], points: [], roles: [], failures: [] },
      "extension.footprint": { rows: [] },
      "extension.marketplace.list": { marketplaces: [] },
    };
    return Promise.resolve({
      status: "succeeded",
      id,
      output: outputs[id] ?? {},
      rev: 1,
      ...this.at(),
    });
  }
}

let server: Server;
/** Give what an answer would start the time to start. */
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 30)));
/** The connection drops and opens again, `between` being what the server does in the meantime. */
async function reopen(between: () => void = () => {}): Promise<void> {
  const dropped = server.socket;
  await act(async () => dropped.drop());
  between();
  await until(() => server.socket !== dropped);
  await act(async () => server.hello());
  await settle();
}
const families = () => servedManifest()?.extensions.map(({ name }) => name);

describe("what a load asks for once (acceptance)", () => {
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
    g.MutationObserver = dom.MutationObserver;
    g.IS_REACT_ACT_ENVIRONMENT = true;
    g.getComputedStyle = dom.getComputedStyle.bind(dom);
    g.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    g.ResizeObserver = class {
      observe(): void {}
      disconnect(): void {}
    };
    // The page's own socket never opens: a test opens one of its own, when it says.
    g.WebSocket = FakeWsSocket;
    setFetchGraphSnapshot(() => Promise.resolve(SNAPSHOT));
    setPostAction((invocation) => server.answer(invocation) as never);
  });

  afterAll(() => {
    setFetchGraphSnapshot(null);
    setPostAction(null);
  });

  beforeEach(() => {
    resetOutlineStore();
    useMigrationsStore.setState({ reading: null });
    dom.history.pushState({}, "", "/node/n.a");
    container = dom.document.createElement("div") as unknown as HTMLDivElement;
    dom.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  /** Load the page, then open its socket: `between` is what the server does in the meantime. */
  async function load(
    between: () => void = () => {},
  ): Promise<ReturnType<typeof createLiveClient>> {
    await act(async () => root.render(<App />));
    await until(
      () => container.querySelector("header")?.textContent.includes("loading…") === false,
    );
    between();
    const client = createLiveClient({
      url: "ws://test/ws",
      makeSocket: () => (server.socket = new FakeWsSocket()),
      backoffInitialMs: 1,
    });
    await act(async () => {
      client.connect();
      server.hello();
    });
    return client;
  }

  it("the manifest and the migrations, when the server still stands at what the page read", async () => {
    server = new Server();
    const client = await load();
    await until(() => useMigrationsStore.getState().reading !== null);
    await settle();
    expect(server.times("kb.manifest")).toBe(1);
    // Nothing the page draws reads an action's schemas, two thirds of the listing.
    expect(server.inputs.get("kb.manifest")).toEqual({ schemas: false });
    expect(server.times("migration.list")).toBe(1);
    client.disconnect();
  });

  it("asks again for a manifest that moved after the page read it and before its socket opened", async () => {
    server = new Server();
    let migrations = 0;
    const client = await load(() => {
      migrations = server.times("migration.list");
      server.compose(["first", "second"], "server.1");
    });
    await until(() => families()?.includes("second") === true);
    await settle();
    expect(server.times("kb.manifest")).toBe(2);
    // The families are what declare migrations, so they are asked about again too.
    expect(server.times("migration.list")).toBe(migrations + 1);
    client.disconnect();
  });

  it("asks again when the server says its manifest moved, once for each", async () => {
    server = new Server();
    const client = await load();
    server.compose(["third"], "server.1");
    await act(async () => server.announce());
    await until(() => families()?.includes("third") === true);
    // Told of the one it has: a change the page made itself, whose manifest it read already.
    await act(async () => server.announce());
    await settle();
    expect(server.times("kb.manifest")).toBe(2);
    client.disconnect();
  });

  it("a socket that opens again asks only a server that was replaced", async () => {
    server = new Server();
    const client = await load();
    await reopen();
    expect(server.times("kb.manifest")).toBe(1);
    server.compose(["replaced"], "another.0");
    await reopen();
    expect(families()).toEqual(["replaced"]);
    expect(server.times("kb.manifest")).toBe(2);
    client.disconnect();
  });

  it.each([
    // What is read together is asked again together.
    ["the migrations", "/node/n.a", "migration.list", ["migration.list"]],
    [
      "Settings' extensions",
      "/settings/extensions",
      "extension.list",
      ["extension.list", "extension.footprint"],
    ],
    [
      "the marketplaces",
      "/settings/extensions",
      "extension.marketplace.list",
      ["extension.marketplace.list"],
    ],
    ["the Atlas", "/atlas", "extension.list", ["extension.list"]],
    ["Backdrop Studio", "/backdrops", "extension.list", ["extension.list"]],
  ])(
    "asks again for %s that failed while kb was away, and for nothing it has",
    async (_reader, path, id, again) => {
      server = new Server();
      server.lost = [id];
      server.loaded = ["atlas", "backdrops"];
      dom.history.pushState({}, "", path);
      const client = await load();
      await until(() => server.times(id) > 0 && server.times("migration.list") > 0);
      await settle();
      let before = 0;
      await reopen(() => {
        server.lost = [];
        before = server.asked.length;
      });
      expect(server.asked.slice(before)).toEqual(again);
      // It has it now, so a connection that opens once more asks nothing.
      await reopen();
      expect(server.asked.slice(before)).toEqual(again);
      expect(server.times("kb.manifest")).toBe(1);
      client.disconnect();
    },
  );

  it("holds the migrations it could not read, once kb is back", async () => {
    server = new Server();
    server.lost = ["migration.list"];
    const client = await load();
    await until(() => typeof useMigrationsStore.getState().reading === "string");
    await reopen(() => (server.lost = []));
    expect(useMigrationsStore.getState().reading).toEqual([]);
    client.disconnect();
  });

  it("asks again whenever a server that names no manifest speaks of one", async () => {
    server = new Server(false);
    const client = await load(() => server.compose(["unnamed"], ""));
    await until(() => families()?.includes("unnamed") === true);
    expect(server.times("kb.manifest")).toBe(2);
    client.disconnect();
  });
});
