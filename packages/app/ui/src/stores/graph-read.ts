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

/** Who refers to each of the nodes looked for so far, in the state of the graph whose nodes `of` are. */
let looked: {
  readonly of: readonly WireNode[];
  readonly referrers: ReadonlyMap<string, readonly string[]>;
} | null = null;

/**
 * The nodes that refer to `id` or to one under it, and would miss it: those
 * under it go with it, and so do its pins (`goingWith`). An index reads
 * its whole graph to say who refers to a node, for any number of them at once
 * (`NodeIndex.referrersOf`), and the rows of a view ask one by one, again at
 * each move of the graph. So the first to ask has it looked for of the whole
 * list it is in, and one of another list, of every node.
 */
function whoRefersInto(id: string): readonly string[] {
  const { index, wireNodes } = useGraphStore.getState();
  if (index === null) return [];
  const { stored } = index;
  const isLooked = looked?.of === wireNodes;
  if (!isLooked || looked?.referrers.has(id) !== true) {
    const list = stored.get(stored.parentOf(id) ?? "")?.children ?? [id];
    const asked = isLooked ? [id, ...wireNodes.map((node) => node.id)] : goingWith(stored, list);
    looked = { of: wireNodes, referrers: index.referrersOf(asked) };
  }
  return referrersInto(looked.referrers, goingWith(stored, [id]));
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
