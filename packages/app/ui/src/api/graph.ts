import { GraphSnapshotSchema, type GraphSnapshot } from "@kb/contracts";
import { reach, Unreached } from "@/api/reach";

/** Whose graph a page holds: kb's, or its own demo graph, whose writes stay in the page. */
export type GraphLoadSource = "api" | "fixtures";

export interface GraphLoadResult {
  snapshot: GraphSnapshot;
  source: GraphLoadSource;
}

export type FetchGraphSnapshotFn = () => Promise<GraphSnapshot>;

/** Whether the page is built to be its own server: its graph is the fixtures, and it asks no server anything. */
export function fixturesForced(): boolean {
  return import.meta.env.VITE_USE_FIXTURES === "1" || import.meta.env.VITE_USE_FIXTURES === "true";
}

/**
 * The page's own demo graph. It is loaded, and folded out of the seed, only
 * for a page that shows it: one a server answers never builds it.
 */
async function demoGraph(): Promise<GraphSnapshot> {
  const { fixtureGraph } = await import("@/api/fixture-graph");
  return GraphSnapshotSchema.parse(fixtureGraph);
}

async function defaultFetchGraphSnapshot(): Promise<GraphSnapshot> {
  const res = await reach("/api/graph");
  if (!res.ok) throw new Error(`GET /api/graph → ${res.status}`);
  const json: unknown = await res.json().catch((cause: unknown) => {
    throw new Unreached(cause);
  });
  return GraphSnapshotSchema.parse(json);
}

let fetchGraphSnapshotImpl: FetchGraphSnapshotFn = defaultFetchGraphSnapshot;

/** Inject a mock for tests (mirrors setPostAction). */
export function setFetchGraphSnapshot(fn: FetchGraphSnapshotFn | null): void {
  fetchGraphSnapshotImpl = fn ?? defaultFetchGraphSnapshot;
}

/** kb's graph now (GET /api/graph). It rejects when none came ({@link Unreached} when kb did not answer). */
export function fetchGraphSnapshot(): Promise<GraphSnapshot> {
  return fetchGraphSnapshotImpl();
}

/**
 * The graph a page opens on: kb's, or the demo graph of a page built to show
 * it. It rejects when kb's did not come: nothing stands in for a person's graph.
 */
export async function loadGraph(): Promise<GraphLoadResult> {
  if (fixturesForced()) return { snapshot: await demoGraph(), source: "fixtures" };
  return { snapshot: await fetchGraphSnapshot(), source: "api" };
}
