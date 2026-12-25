import { afterEach, describe, expect, it, vi } from "vitest";
import { fixtureGraph } from "@/api/fixture-graph";
import { fetchGraphSnapshot, loadGraph, setFetchGraphSnapshot } from "@/api/graph";

const origFetch = globalThis.fetch;

describe("graph load vs strict resync", () => {
  afterEach(() => {
    globalThis.fetch = origFetch;
    setFetchGraphSnapshot(null);
  });

  it("loadGraph falls back to fixtures on network failure (cold boot only)", async () => {
    globalThis.fetch = async () => {
      throw new Error("offline");
    };

    const result = await loadGraph();
    expect(result.source).toBe("fixtures");
    expect(result.snapshot.nodes.length).toBeGreaterThan(0);
  });

  it("loads the demo graph only for a page that shows it", async () => {
    let loads = 0;
    vi.resetModules();
    vi.doMock("@/api/fixture-graph", () => {
      loads += 1;
      return { fixtureGraph };
    });
    const page = await import("@/api/graph");

    globalThis.fetch = async () => new Response(JSON.stringify(fixtureGraph));
    expect((await page.loadGraph()).source).toBe("api");
    expect(loads).toBe(0);

    globalThis.fetch = async () => {
      throw new Error("offline");
    };
    expect((await page.loadGraph()).source).toBe("fixtures");
    expect(loads).toBe(1);
    vi.doUnmock("@/api/fixture-graph");
  });

  it("fetchGraphSnapshot throws and never returns fixtures on failure", async () => {
    globalThis.fetch = async () => {
      throw new Error("offline");
    };

    await expect(fetchGraphSnapshot()).rejects.toThrow(/offline|GET \/api\/graph/);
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
