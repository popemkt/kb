import { afterEach, describe, expect, it, vi } from "vitest";
import { fixtureGraph } from "@/api/fixture-graph";
import { fetchGraphSnapshot, loadGraph, setFetchGraphSnapshot } from "@/api/graph";
import { Unreached } from "@/api/reach";

const origFetch = globalThis.fetch;

describe("the graph a page opens on", () => {
  afterEach(() => {
    globalThis.fetch = origFetch;
    setFetchGraphSnapshot(null);
  });

  it("opens on kb's graph, or on nothing", async () => {
    globalThis.fetch = async () => new Response(JSON.stringify(fixtureGraph));
    expect((await loadGraph()).source).toBe("api");

    globalThis.fetch = async () => new Response(null, { status: 502 });
    await expect(loadGraph()).rejects.toBeInstanceOf(Unreached);
    globalThis.fetch = async () => new Response('{"rev":1,"nod');
    await expect(loadGraph()).rejects.toBeInstanceOf(Unreached);
    globalThis.fetch = async () => new Response(null, { status: 500 });
    await expect(loadGraph()).rejects.toThrow("GET /api/graph → 500");
  });

  it("loads the demo graph only for a page built to show it", async () => {
    let loads = 0;
    vi.resetModules();
    vi.doMock("@/api/fixture-graph", () => {
      loads += 1;
      return { fixtureGraph };
    });
    const page = await import("@/api/graph");

    globalThis.fetch = async () => {
      throw new Error("offline");
    };
    await expect(page.loadGraph()).rejects.toThrow("kb is not reachable");
    expect(loads).toBe(0);

    vi.stubEnv("VITE_USE_FIXTURES", "1");
    expect(await page.loadGraph()).toEqual({ snapshot: fixtureGraph, source: "fixtures" });
    expect(loads).toBe(1);
    vi.unstubAllEnvs();
    vi.doUnmock("@/api/fixture-graph");
  });

  it("fetchGraphSnapshot returns parsed api snapshot when ok", async () => {
    globalThis.fetch = async () =>
      new Response(JSON.stringify(fixtureGraph), {
        headers: { "content-type": "application/json" },
      });

    const snap = await fetchGraphSnapshot();
    expect(snap.rev).toBe(fixtureGraph.rev);
    expect(snap.nodes.some((n) => n.id === "n.root-a")).toBe(true);
  });
});
