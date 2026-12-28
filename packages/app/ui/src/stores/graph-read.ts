/**
 * The page's graph as a graph source (`@kb/ui-sdk` → `lib/graph-read`):
 * what a row's tracked read of the graph answers from — the rows of the
 * projection the page stands in (`pageRows`), and the graph store's schema,
 * query answers and index (which nodes are virtual, who seeds each, and who
 * refers to it). The page's `BrowserHost` answers its graph reads from this
 * same source.
 */
import type { WireNode } from "@kb/contracts";
import { goingWith } from "@kb/model";
import { type GraphSource, referrersInto, schemaOf } from "@kb/ui-sdk";
import { subscribeAnswers, useGraphStore } from "@/stores/graph.store";
import { pageRows, subscribePage } from "@/stores/page";

/** Who refers into each node asked about so far, in the state of the graph whose nodes `of` are. */
let looked: {
  readonly of: readonly WireNode[];
  readonly into: Map<string, readonly string[]>;
} | null = null;

/**
 * The nodes that refer to each of `ids` or to one under it, and would miss
 * it: those under it go with it, and so do its pins (`goingWith`). An index
 * walks its whole graph to answer (`NodeIndex.referrersOf`), for one node or
 * for many, and a view asks again whenever the page tells of a change of any
 * kind. So those asked about together are looked for in one walk, only they
 * are, and an answer stands for as long as the graph's state does.
 */
function whoRefersInto(ids: readonly string[]): ReadonlyMap<string, readonly string[]> {
  const { index, wireNodes } = useGraphStore.getState();
  if (index === null) return new Map();
  const { stored } = index;
  looked = looked?.of === wireNodes ? looked : { of: wireNodes, into: new Map() };
  const { into } = looked;
  const asked = ids.filter((id) => !into.has(id));
  if (asked.length > 0) {
    const referrers = index.referrersOf(goingWith(stored, asked));
    for (const id of asked) into.set(id, referrersInto(referrers, goingWith(stored, [id])));
  }
  return into;
}

export const pageGraph: GraphSource = {
  subscribe: (listener) => {
    const offPage = subscribePage(listener);
    const offAnswers = subscribeAnswers(listener);
    return () => {
      offPage();
      offAnswers();
    };
  },
  nodes: pageRows,
  schema: () => schemaOf(useGraphStore.getState()),
  queries: () => useGraphStore.getState().queries,
  isVirtual: (id) => useGraphStore.getState().index?.isVirtual(id) ?? false,
  ownerOf: (id) => useGraphStore.getState().index?.related(id, ":node/owner")[0] ?? null,
  referrersInto: whoRefersInto,
};
