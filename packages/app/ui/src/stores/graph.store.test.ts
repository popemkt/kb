import { ONTOLOGY_IDS } from "@kb/ontologies";
import { ontologyScope, ontologyUiPlugin } from "@kb/ontologies-ui";
/**
 * The graph store on its own: the replica, where the page stands in it (zoom
 * and scope), the write history, and what it asks of the projection the page
 * edits through. No outline is loaded here; the projection is a recording
 * stand-in, so these properties hold for any projection that installs itself.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { create } from "zustand";
import type { ActionRequest, WireNode } from "@kb/contracts";
import { present } from "@kb/model";
import {
  EMPTY_PROJECTION,
  type GraphChange,
  inScope,
  type PageGraphState,
  type PageProjection,
  scopedWireOf,
  UNDO_DEPTH,
  wireToOutlineMap,
  WORKSPACE_ROOT_ID,
} from "@kb/ui-sdk";
import { installDomGlobals, type InstalledDom } from "@kb/ui-test-kit";
import { layoutUiPlugin } from "@/components/layout/plugin";
import { syncPagePlugins } from "@/test-support/page-plugins";
import { fixtureGraph } from "@/api/fixture-graph";
import {
  type GraphStateData,
  providePageProjection,
  startOutlineLocation,
  useGraphStore,
  withdrawPageProjection,
} from "@/stores/graph.store";
import { resetGraphStore } from "@/test-support/graph-store";
import { brokenOntology, node, ontologyWire, secondOntology } from "@/test-support/ontology-wire";

const graph = () => useGraphStore.getState();

const wire = (id: string, text: string): WireNode => node(id, text);

function seed(): void {
  graph().hydrateFromWire(structuredClone(fixtureGraph.nodes), fixtureGraph.rev, "fixtures");
}

function hydrate(nodes: WireNode[] = ontologyWire()): void {
  graph().hydrateFromWire(nodes, 7, "fixtures");
}

beforeEach(() => resetGraphStore());

describe("the replica", () => {
  it("builds a GraphIndex replica on hydrate", () => {
    seed();
    const ix = present(graph().index, "index");
    expect(ix.getNode("n.root-a")).toBeDefined();
    expect(ix.generation).toBeGreaterThan(0);
  });

  it("applyTx upserts new nodes and bumps rev + index generation", () => {
    seed();
    const genBefore = present(graph().index, "index").generation;
    graph().applyTx([wire("n.new", "fresh node")], [], { rev: 2 });
    expect(graph().rev).toBe(2);
    expect(graph().wireNodes.some((n) => n.id === "n.new")).toBe(true);
    const ix = present(graph().index, "index");
    expect(ix.getNode("n.new")).toBeDefined();
    expect(ix.generation).toBeGreaterThan(genBefore);
  });

  it("search finds by text substring", () => {
    seed();
    expect(
      graph()
        .search("localStorage")
        .map((h) => h.id),
    ).toEqual(["n.grandchild"]);
  });
});

describe("the zoom", () => {
  it("zoomTo moves the root and zoomHome returns it home", () => {
    seed();
    graph().zoomTo("n.root-a");
    expect(graph().rootNodeId).toBe("n.root-a");
    graph().zoomHome();
    expect(graph().rootNodeId).toBe(WORKSPACE_ROOT_ID);
  });

  it("falls back to home when the zoomed node is deleted", () => {
    seed();
    graph().zoomTo("n.root-c");
    graph().applyTx([], ["n.root-c"], { rev: 2 });
    expect(graph().rootNodeId).toBe(WORKSPACE_ROOT_ID);
  });
});

const path = () => window.location.pathname;

/** Move the address bar as back and forward do: the location changes, then `popstate`. */
function travel(to: string): void {
  window.history.replaceState({}, "", to);
  window.dispatchEvent(new window.PopStateEvent("popstate"));
}

describe("the outline location", () => {
  let dom: InstalledDom;
  let stop: () => void;

  beforeEach(() => {
    dom = installDomGlobals();
    syncPagePlugins([layoutUiPlugin, ontologyUiPlugin]);
    stop = startOutlineLocation();
  });
  afterEach(() => {
    stop();
    dom.restore();
  });

  it("a zoom pushes its location, and going home pushes /", () => {
    seed();
    const before = window.history.length;
    graph().zoomTo("n.root-a");
    expect(path()).toBe("/outline/n.root-a");
    graph().zoomHome();
    expect(path()).toBe("/");
    expect(window.history.length).toBe(before + 2);
  });

  it("the page stands where the URL names, on back and forward", () => {
    seed();
    travel("/outline/n.root-a");
    expect(graph().rootNodeId).toBe("n.root-a");
    travel("/");
    expect(graph().rootNodeId).toBe(WORKSPACE_ROOT_ID);
  });

  it("a zoomed node deleted under the page puts the URL at home", () => {
    seed();
    graph().zoomTo("n.root-c");
    graph().applyTx([], ["n.root-c"], { rev: 2 });
    expect(graph().rootNodeId).toBe(WORKSPACE_ROOT_ID);
    expect(path()).toBe("/");
  });

  it("follows the zoom on a scoped link with equivalent percent encoding", () => {
    hydrate();
    travel("/o/o%2E1/outline/n.b");
    graph().setScope(ontologyScope("o.1"));
    expect(graph().rootNodeId).toBe("n.b");
    expect(graph().homeRootId).toBe("o.1");
  });

  it("waits for the route that owns a scoped zoom before following it", () => {
    hydrate();
    syncPagePlugins([layoutUiPlugin]);
    travel("/o/o.1/outline/n.b");
    graph().setScope(ontologyScope("o.1"));
    expect(graph().rootNodeId).toBe("o.1");
    syncPagePlugins([layoutUiPlugin, ontologyUiPlugin]);
    expect(graph().rootNodeId).toBe("n.b");
  });

  it("can still zoom to a node named outline outside a scope", () => {
    hydrate([node("outline", "A node")]);
    travel("/outline/outline");
    expect(graph().rootNodeId).toBe("outline");
  });

  it("returns from a zoom when the scope root itself is named outline", () => {
    hydrate(ontologyWire().map((row) => (row.id === "o.1" ? { ...row, id: "outline" } : row)));
    const home = "/o/outline/outline";
    travel(`${home}/n.b`);
    graph().setScope(ontologyScope("outline"));
    expect(graph().rootNodeId).toBe("n.b");
    travel(home);
    expect(graph().rootNodeId).toBe("outline");
    travel(`${home}/n.b`);
    expect(graph().rootNodeId).toBe("n.b");
    travel("/o/%6Futline/outline");
    expect(graph().rootNodeId).toBe("outline");
  });

  it("a zoom out of the scope is one step, to the unscoped outline", () => {
    hydrate();
    travel("/o/o.1/outline");
    graph().setScope(ontologyScope("o.1"));
    const before = window.history.length;
    graph().zoomTo("n.other");
    expect(path()).toBe("/outline/n.other");
    expect(graph().pageScope).toBeNull();
    expect(graph().rootNodeId).toBe("n.other");
    expect(window.history.length).toBe(before + 1);
  });

  it("reaching a node outside the scope leaves it in the URL too", () => {
    hydrate();
    travel("/o/o.1/outline");
    graph().setScope(ontologyScope("o.1"));
    expect(graph().reach("n.other")).toBe(true);
    expect(graph().pageScope).toBeNull();
    expect(path()).toBe("/");
  });

  it("leaving the scope returns to the zoom the page entered it from", () => {
    hydrate();
    graph().zoomTo("n.other");
    travel("/o/o.1/outline");
    graph().setScope(ontologyScope("o.1"));
    graph().leaveScope();
    expect(path()).toBe("/outline/n.other");
  });
});

describe("ontology scope", () => {
  beforeEach(() => hydrate());

  it("makes the ontology the zoom root and home root", () => {
    graph().setScope(ontologyScope("o.1"));
    expect(graph().rootNodeId).toBe("o.1");
    expect(graph().homeRootId).toBe("o.1");
  });

  it("replaces the membership and root even when the path stays the same", () => {
    const original = ontologyScope("o.1");
    graph().setScope(original);
    expect(graph().scopeMembers?.has("n.b")).toBe(true);
    const empty = { ...original, resolve: () => ({ members: new Set<string>(), warnings: [] }) };
    graph().setScope(empty);
    expect(graph().scopeMembers).toEqual(new Set());
    graph().setScope({ ...empty, root: "n.other" });
    expect(graph().homeRootId).toBe("n.other");
  });

  it("keeps wireNodes and index global — scope is a projection", () => {
    graph().setScope(ontologyScope("o.1"));
    expect(graph().wireNodes.map((n) => n.id)).toContain("n.other");
    expect(graph().index?.getNode("n.other")).toBeDefined();
  });

  it("scopes search", () => {
    expect(
      graph()
        .search("unrelated")
        .map((r) => r.id),
    ).toEqual(["n.other"]);
    graph().setScope(ontologyScope("o.1"));
    expect(graph().search("unrelated")).toEqual([]);
    expect(
      graph()
        .search("alpha")
        .map((r) => r.id),
    ).toEqual(["n.a"]);
  });

  it("restores the previous root and clears membership on exit", () => {
    graph().zoomTo("n.other");
    expect(graph().rootNodeId).toBe("n.other");
    graph().setScope(ontologyScope("o.1"));
    expect(graph().rootNodeId).toBe("o.1");
    graph().setScope(null);
    const s = graph();
    expect(s.pageScope).toBeNull();
    expect(s.scopeMembers).toBeNull();
    expect(s.scopeWarnings).toEqual([]);
    expect(s.preScopeRootId).toBeNull();
    expect(s.rootNodeId).toBe("n.other");
    expect(s.homeRootId).toBe(WORKSPACE_ROOT_ID);
  });

  it("keeps the root it entered from across a switch to another ontology", () => {
    hydrate([...ontologyWire(), secondOntology()]);
    graph().zoomTo("n.other");
    graph().setScope(ontologyScope("o.1"));
    expect(graph().preScopeRootId).toBe("n.other");
    graph().setScope(ontologyScope("o.2"));
    expect(graph().preScopeRootId).toBe("n.other");
    expect(graph().rootNodeId).toBe("o.2");
    graph().setScope(null);
    expect(graph().rootNodeId).toBe("n.other");
  });

  it("falls back to the workspace root when the previous root is gone", () => {
    graph().setScope(ontologyScope("o.1"));
    graph().applyTx([], ["n.other"]);
    graph().setScope(null);
    expect(graph().rootNodeId).toBe(WORKSPACE_ROOT_ID);
  });

  it("leaves the scope rather than dead-ending on a non-member jump", () => {
    graph().setScope(ontologyScope("o.1"));
    graph().zoomTo("n.other");
    expect(graph().pageScope).toBeNull();
    expect(graph().rootNodeId).toBe("n.other");
  });

  it("re-resolves membership after a local optimistic edit at the same rev", () => {
    graph().setScope(ontologyScope("o.1"));
    expect([...present(graph().scopeMembers, "ontology members")].toSorted()).toEqual([
      "n.a",
      "n.b",
    ]);
    // Exclude n.b with no rev bump — exactly what an optimistic tx looks like.
    const onto = present(
      graph().wireNodes.find((n) => n.id === "o.1"),
      "ontology wire",
    );
    graph().applyTx(
      [
        {
          ...onto,
          props: { ...onto.props, [ONTOLOGY_IDS.ontoExcludeField]: [{ t: "ref", v: "n.b" }] },
        },
      ],
      [],
    );
    expect(graph().rev).toBe(7);
    expect([...present(graph().scopeMembers, "ontology members")]).toEqual(["n.a"]);
  });

  it("a fresh hydrate clears the scope", () => {
    graph().setScope(ontologyScope("o.1"));
    hydrate();
    expect(graph().pageScope).toBeNull();
    expect(graph().rootNodeId).toBe(WORKSPACE_ROOT_ID);
  });

  it("a broken ontology still opens, surfacing warnings instead of throwing", () => {
    graph().hydrateFromWire([...ontologyWire(), brokenOntology()], 8, "fixtures");
    graph().setScope(ontologyScope("o.bad"));
    expect(graph().pageScope?.root).toBe("o.bad");
    expect(graph().scopeWarnings.length).toBeGreaterThan(0);
  });
});

/** The ids a projection of the scope holds: what `inScope` must answer for. */
function projected(s: GraphStateData): Set<string> {
  return new Set(wireToOutlineMap(scopedWireOf(s)).keys());
}

function expectInScopeMatchesProjection(): void {
  const s = graph();
  const keys = projected(s);
  for (const id of [...s.wireNodes.map((n) => n.id), WORKSPACE_ROOT_ID, "n.unknown"]) {
    expect(inScope(s, id), id).toBe(keys.has(id));
  }
}

describe("what a scope shows", () => {
  it("unscoped, holds every node and the workspace root", () => {
    hydrate();
    expectInScopeMatchesProjection();
  });

  it("scoped, holds the members and the ontology itself", () => {
    hydrate();
    graph().setScope(ontologyScope("o.1"));
    expectInScopeMatchesProjection();
    expect(inScope(graph(), "o.1")).toBe(true);
    expect(inScope(graph(), "n.other")).toBe(false);
  });

  it("holds the same set after a write under a scope", () => {
    hydrate();
    graph().setScope(ontologyScope("o.1"));
    graph().applyTx([], ["n.b"]);
    expectInScopeMatchesProjection();
  });
});

const step = (n: number) => ({
  inverse: [{ id: "node.update", input: { n } }] as ActionRequest[],
});

/** An undo that puts a row back at `position`, counted over the rows `among`. */
const place = (position: number, among: readonly string[]) => ({
  id: "node.update",
  input: { id: "other", parent: "page", position },
  among,
});

describe("the write history", () => {
  it("moves one entry between the stacks on undo and redo, and a new write drops redo", () => {
    graph().recordUndo(step(1));
    graph().recordUndo(step(2));
    expect(graph().beginStep("undo")?.entry).toEqual(step(2));
    expect(graph().redoStack).toEqual([step(2)]);
    expect(graph().beginStep("redo")?.entry).toEqual(step(2));
    expect(graph().undoStack).toEqual([step(1), step(2)]);
    graph().beginStep("undo");
    graph().recordUndo(step(3));
    expect(graph().redoStack).toEqual([]);
    expect(graph().beginStep("redo")).toBeNull();
  });

  it("finds the newest step that stands, and those refused before that are newer, to try again first", () => {
    const [one, two, three] = [
      step(1),
      { ...step(2), refused: "now" as const },
      { ...step(3), refused: "now" as const },
    ];
    for (const entry of [one, two, three]) graph().recordUndo(entry);
    expect(graph().beginStep("undo")).toMatchObject({ entry: one, again: [three, two] });
    expect(graph().undoStack).toEqual([two, three]);
    // None stands now, but each may be taken by the time it is asked again.
    expect(graph().beginStep("undo")).toMatchObject({ entry: null, again: [three, two] });
    graph().stepOver("undo", two);
    expect(graph().undoStack).toEqual([three]);
    expect(graph().redoStack).toEqual([one, two]);
  });

  it("goes past a step the server refused once, and tries it on the press after", () => {
    const refused = { ...step(3), refused: "later" as const };
    for (const entry of [step(1), step(2), refused]) graph().recordUndo(entry);
    expect(graph().beginStep("undo")).toMatchObject({ entry: step(2), again: [] });
    expect(graph().beginStep("undo")).toMatchObject({ entry: step(1), again: [step(3)] });
    // With no other step to take, a press tries it whenever it was refused.
    refused.refused = "later";
    expect(graph().beginStep("undo")).toMatchObject({ entry: null, again: [step(3)] });
    expect(graph().undoStack).toEqual([refused]);
  });

  it("puts a step that was not taken back in its place, under what was written since", () => {
    const [one, two, three, four] = [step(1), step(2), step(3), step(4)];
    for (const entry of [one, two, three]) graph().recordUndo(entry);
    const last = graph().beginStep("undo");
    const before = graph().beginStep("undo");
    graph().recordUndo(four);
    graph().stepBack("undo", two, before?.found ?? []);
    expect(graph().undoStack).toEqual([one, two, four]);
    graph().stepBack("undo", three, last?.found ?? []);
    expect(graph().undoStack).toEqual([one, two, three, four]);
    expect(graph().redoStack).toEqual([]);
  });

  it("leaves an empty row that has gone out of the steps, and keeps a step that says nothing of it", () => {
    const row = node("row", "");
    const kept = [{ id: "node.update", input: { id: "other", text: "x" } }];
    const undo = {
      inverse: [
        { id: "node.delete", input: { id: "row" } },
        { id: "node.putBack", input: { nodes: [node("page", "words"), row], parent: null } },
        { id: "node.putBack", input: { nodes: [row], parent: "page" } },
      ],
    };
    graph().recordUndo({ inverse: kept });
    graph().recordUndo(undo);
    graph().forgetNode("row");
    expect(undo.inverse).toEqual([
      { id: "node.putBack", input: { nodes: [node("page", "words")], parent: null } },
    ]);
    expect(graph().undoStack[0]?.inverse).toBe(kept);
  });

  it("puts a row back one place nearer the start once a row its place counted has gone", () => {
    const undo = {
      inverse: [
        place(3, ["row", "a", "blank", "other"]),
        place(1, ["a", "other", "row"]),
        place(1, ["a", "other"]),
      ],
    };
    graph().recordUndo(undo);
    graph().forgetNode("row");
    const [first, ...rest] = undo.inverse;
    expect(first).toEqual(place(2, ["a", "blank", "other"]));
    expect(rest).toEqual([place(1, ["a", "other", "row"]), place(1, ["a", "other"])]);
    graph().forgetNode("blank");
    expect(undo.inverse[0]).toEqual(place(1, ["a", "other"]));
  });

  it("puts a row back whole where it held something, though the row of its id has gone empty since", () => {
    const words = [{ id: "node.putBack", input: { nodes: [node("row", "words")], parent: null } }];
    graph().recordUndo({ inverse: words });
    graph().forgetNode("row");
    expect(graph().undoStack[0]?.inverse).toBe(words);
  });

  it.each([
    ["words", { id: "node.update", input: { id: "row", text: "two" } }],
    ["a row", { id: "node.update", input: { id: "two", parent: "row" } }],
    ["a deleted row", { id: "node.putBack", input: { nodes: [node("two", "")], parent: "row" } }],
  ])("makes nothing again of a step that puts %s in a row that has gone", (_, fills) => {
    graph().recordUndo({ inverse: [fills, { id: "node.delete", input: { id: "three" } }] });
    // What was done is still taken back; made again by half, it would lose what it moved.
    const taken = graph().beginStep("undo");
    graph().forgetNode("row");
    expect(taken?.entry?.inverse).toEqual([]);
    expect(graph().beginStep("redo")).toBeNull();
  });

  it("keeps at most UNDO_DEPTH entries, the oldest dropped first", () => {
    for (let n = 0; n < UNDO_DEPTH + 10; n += 1) graph().recordUndo(step(n));
    expect(graph().undoStack).toHaveLength(UNDO_DEPTH);
    expect(graph().undoStack[0]).toEqual(step(10));
  });
});

/** The revision of a state the store handed on: the store hands its whole state. */
const revOf = (state: PageGraphState): number =>
  "rev" in state && typeof state.rev === "number" ? state.rev : -1;

describe("the editing projection", () => {
  /** What the stand-in projection holds of its own: a store, as the page's projection has. */
  const useFollowed = create<{ rev: number; changes: GraphChange[] }>()(() => ({
    rev: -1,
    changes: [] as GraphChange[],
  }));

  /** Each member as told, with the graph states it was handed: it reads nothing else. */
  type Told =
    | {
        readonly member: "follow";
        readonly change: GraphChange;
        readonly prev: PageGraphState;
        readonly next: PageGraphState;
      }
    | { readonly member: "leave" };
  let told: Array<{ readonly told: Told; readonly held: GraphStateData }> = [];

  /** Record what was told, beside the state the store held when it was told. */
  const record = (entry: Told) => told.push({ told: entry, held: graph() });

  const projection: PageProjection = {
    ...EMPTY_PROJECTION,
    follow: (change, prev, next) => {
      record({ member: "follow", change, prev, next });
      useFollowed.setState((s) => ({ rev: revOf(next), changes: [...s.changes, change] }));
    },
    leave: () => record({ member: "leave" }),
  };

  beforeEach(() => {
    told = [];
    useFollowed.setState({ rev: -1, changes: [] });
    providePageProjection(projection);
  });
  afterEach(() => withdrawPageProjection(projection));

  /** Every notification either store sends, as the pair of states it lets a reader see. */
  function watch(): {
    seen: Array<{ rev: number; followed: number }>;
    stop: () => void;
  } {
    const seen: Array<{ rev: number; followed: number }> = [];
    const look = () => seen.push({ rev: graph().rev, followed: useFollowed.getState().rev });
    const offGraph = useGraphStore.subscribe(look);
    const offFollowed = useFollowed.subscribe(look);
    return {
      seen,
      stop: () => {
        offGraph();
        offFollowed();
      },
    };
  }

  it("is told once per move, by the move's kind", () => {
    hydrate();
    graph().applyTx([wire("n.new", "x")], [], { rev: 8 });
    graph().refreshFromWire(graph().wireNodes, 9);
    graph().setScope(ontologyScope("o.1"));
    expect(useFollowed.getState().changes).toEqual(["load", "tx", "resync", "scope"]);
  });

  it("follow is handed the state being left and the one the store then holds", () => {
    hydrate();
    told = [];
    graph().applyTx([wire("n.new", "x")], [], { rev: 8 });
    const [entry] = told;
    if (entry?.told.member !== "follow") throw new Error("follow was not told");
    expect(entry.told.prev).toBe(entry.held);
    expect(revOf(entry.told.next)).toBe(8);
    expect(entry.told.next.wireNodes).toBe(graph().wireNodes);
  });

  it("a reader never sees the projection behind the graph", () => {
    hydrate();
    const { seen, stop } = watch();
    graph().applyTx([wire("n.new", "x")], [], { rev: 8 });
    graph().refreshFromWire(graph().wireNodes, 9);
    stop();
    expect(seen.length).toBeGreaterThan(0);
    for (const look of seen) expect(look.followed).toBeGreaterThanOrEqual(look.rev);
    expect(seen.at(-1)).toMatchObject({ rev: 9, followed: 9 });
  });

  it("a zoom and the way home let go of the page while the store still stands at it", () => {
    seed();
    told = [];
    graph().zoomTo("n.root-a");
    graph().zoomHome();
    expect(told.map(({ told: t }) => t.member)).toEqual(["leave", "leave"]);
    expect(told.map(({ held }) => held.rootNodeId)).toEqual([WORKSPACE_ROOT_ID, "n.root-a"]);
    expect(graph().rootNodeId).toBe(WORKSPACE_ROOT_ID);
  });

  it("a scope change lets go of the page before it is followed", () => {
    hydrate();
    told = [];
    graph().setScope(ontologyScope("o.1"));
    expect(told.map(({ told: t }) => t.member)).toEqual(["leave", "follow"]);
  });

  it("one installed after a load follows it at once; one withdrawn leaves, then is no longer told", () => {
    withdrawPageProjection(projection);
    hydrate();
    useFollowed.setState({ changes: [] });
    providePageProjection(projection);
    expect(useFollowed.getState().changes).toEqual(["load"]);
    told = [];
    withdrawPageProjection(projection);
    expect(told.map(({ told: t }) => t.member)).toEqual(["leave"]);
    graph().applyTx([wire("n.new", "x")], []);
    expect(useFollowed.getState().changes).toEqual(["load"]);
  });
});
