/**
 * A query a component reads through its graph view is that component's
 * dependency: when the replica moves the query is asked again, and the
 * component re-renders with the new answer. Before, a read through the view
 * was not watched, and a move left the old rows on screen (review of #5).
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Window } from "happy-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type KbNode, SYSTEM_IDS } from "@kb/model";
import { answerOf, GraphIndex, derivedWith } from "@kb/query";
import { type GraphSource, useGraphReadThrough } from "./graph-read";
import { ReplicaQueries } from "./replica-queries";
import { schemaOf, schemaOfGraph, trashedOf } from "./schema";
import type { NodeMap } from "./types";

const IDS = "[:find ?id :where [?n :node/id ?id]]";

function node(id: string): KbNode {
  return {
    id,
    text: id,
    props: {},
    children: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

/** A graph's snapshots as a source, one after another. */
function snapshots(first: KbNode[]) {
  const listeners = new Set<() => void>();
  let wireNodes = first;
  const schema = () => schemaOf({ wireNodes });
  const source: GraphSource = {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    nodes: schema,
    schema,
    queries: () => null,
    isVirtual: () => false,
    ownerOf: () => null,
    referrersInto: () => new Map(),
  };
  const move = (next: KbNode[]) =>
    act(() => {
      wireNodes = next;
      for (const listener of listeners) listener();
    });
  return { source, move };
}

const turns = async () => {
  for (let turn = 0; turn < 4; turn += 1) await new Promise((r) => setTimeout(r, 0));
};

describe("a graph view's query reads (component)", () => {
  let dom: Window;
  let container: HTMLDivElement;
  let root: Root;

  beforeAll(() => {
    dom = new Window();
    const g = globalThis as Record<string, unknown>;
    g.window = dom;
    g.document = dom.document;
    g.HTMLElement = dom.HTMLElement;
    g.Node = dom.Node;
    g.IS_REACT_ACT_ENVIRONMENT = true;
  });

  beforeEach(() => {
    container = dom.document.createElement("div") as unknown as HTMLDivElement;
    dom.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("asks a query read through the view again when the replica moves, and shows its answer", async () => {
    const index = new GraphIndex([node("a")], { derived: derivedWith({}) });
    let asked = 0;
    const queries = new ReplicaQueries(
      {
        run: async (request) => {
          asked += 1;
          return answerOf(index, request, () => performance.now());
        },
      },
      () => index.generation,
      {
        now: () => Date.now(),
        set: (run, ms) => {
          const handle = setTimeout(run, ms);
          return () => clearTimeout(handle);
        },
      },
    );
    // Nothing but the graph store tells the view of a move: no other watched
    // query brings an answer by the way.
    const listeners = new Set<() => void>();
    const tell = () => {
      for (const listener of listeners) listener();
    };
    queries.subscribe(tell);
    const outline: NodeMap = new Map();
    const schema = schemaOfGraph(outline);
    const source: GraphSource = {
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      nodes: () => outline,
      schema: () => schema,
      queries: () => queries,
      isVirtual: () => false,
      ownerOf: () => null,
      referrersInto: () => new Map(),
    };
    function Ids() {
      const graph = useGraphReadThrough(source);
      const run = graph.queries?.runner() ?? (() => []);
      return createElement(
        "p",
        null,
        run(IDS)
          .map(([id]) => String(id))
          .toSorted()
          .join(","),
      );
    }

    await act(async () => {
      root.render(createElement(Ids));
      await turns();
    });
    expect(container.textContent).toBe("a");
    const before = asked;

    await act(async () => {
      index.applyTx({ upserts: [node("b")], deletes: [] });
      queries.moved();
      tell();
      await turns();
    });
    expect(asked).toBeGreaterThan(before);
    expect(container.textContent).toBe("a,b");
  });

  it("depends on the rows that name a definition, and on no other", async () => {
    const tagged = (id: string, text = id): KbNode => ({
      ...node(id),
      text,
      props: { [SYSTEM_IDS.typeField]: [{ t: "ref", v: "t.x" }] },
    });
    const { source, move } = snapshots([tagged("a"), node("b")]);
    const rendered = vi.fn();
    function Named() {
      rendered();
      const { schema } = useGraphReadThrough(source);
      const texts = schema.naming("t.x").map((row) => row.text);
      return createElement("p", null, texts.join(","));
    }
    act(() => root.render(createElement(Named)));
    expect(container.textContent).toBe("a");
    rendered.mockClear();
    move([tagged("a"), { ...node("b"), text: "typed" }]);
    move([tagged("a"), node("b"), node("c")]);
    expect(rendered).not.toHaveBeenCalled();
    move([tagged("a", "renamed"), node("b"), node("c")]);
    expect(container.textContent).toBe("renamed");
    move([tagged("a", "renamed"), tagged("b"), node("c")]);
    expect(container.textContent).toBe("renamed,b");
    move([node("a"), tagged("b"), node("c")]);
    expect(container.textContent).toBe("b");
  });

  it("depends on what a row shows, and on nothing else it says", () => {
    const showing = (target: string): KbNode => ({
      ...node("a"),
      props: { [SYSTEM_IDS.refTargetField]: [{ t: "ref", v: target }] },
    });
    const { source, move } = snapshots([node("a"), node("b"), node("c")]);
    const rendered = vi.fn();
    function Shown() {
      rendered();
      const { schema } = useGraphReadThrough(source);
      return createElement("p", null, String(schema.shownIdOf("a")));
    }
    act(() => root.render(createElement(Shown)));
    expect(container.textContent).toBe("a");
    rendered.mockClear();
    move([{ ...node("a"), text: "typed", children: ["b"] }, node("b"), node("c")]);
    expect(rendered).not.toHaveBeenCalled();
    move([showing("b"), node("b"), node("c")]);
    expect(container.textContent).toBe("b");
    move([showing("c"), node("b"), node("c")]);
    expect(container.textContent).toBe("c");
    move([node("b"), node("c")]);
    expect(container.textContent).toBe("undefined");
  });

  it("asks who refers to the nodes it read all at once, and depends on those answers", () => {
    const { source, move } = snapshots([node("a")]);
    let by: Record<string, string[]> = { a: ["x"], b: [] };
    const referrersInto = vi.fn(() => new Map(Object.entries(by)));
    const asking: GraphSource = { ...source, referrersInto };
    const rendered = vi.fn();
    function Referred() {
      rendered();
      const { referrersInto: into } = useGraphReadThrough(asking);
      const said = ["a", "b"].map((id) => into([id]).get(id)?.join("+"));
      return createElement("p", null, said.join(","));
    }
    act(() => root.render(createElement(Referred)));
    expect(container.textContent).toBe("x,");
    rendered.mockClear();
    referrersInto.mockClear();
    by = { a: ["x"], b: [], c: ["y"] };
    move([node("a"), node("c")]);
    expect(rendered).not.toHaveBeenCalled();
    expect(referrersInto.mock.calls).toEqual([[["a", "b"]]]);
    by = { a: ["x", "z"], b: [] };
    move([node("a")]);
    expect(container.textContent).toBe("x+z,");
  });

  it("depends on whether one row is in Trash, and on no other's", () => {
    const [trash, a, b] = [node(SYSTEM_IDS.trash), node("a"), node("b")];
    const { source, move } = snapshots([trash, a, b]);
    const rendered = vi.fn();
    function Root() {
      rendered();
      const { schema } = useGraphReadThrough(source);
      return createElement("p", null, String(schema.trashRootOf("a")));
    }
    act(() => root.render(createElement(Root)));
    expect(container.textContent).toBe("undefined");
    rendered.mockClear();
    move([{ ...trash, children: ["b"] }, a, b]);
    expect(rendered).not.toHaveBeenCalled();
    move([{ ...trash, children: ["b"] }, a, { ...b, children: ["a"] }]);
    expect(container.textContent).toBe("b");
  });

  it("depends on what is in Trash, and not on what those nodes say", () => {
    const [trash, gone] = [node(SYSTEM_IDS.trash), node("gone")];
    const { source, move } = snapshots([{ ...trash, children: ["gone"] }, gone, node("a")]);
    const rendered = vi.fn();
    function Gone() {
      rendered();
      const { schema } = useGraphReadThrough(source);
      return createElement("p", null, [...trashedOf(schema).keys()].join(","));
    }
    act(() => root.render(createElement(Gone)));
    expect(container.textContent).toBe("gone");
    rendered.mockClear();
    move([{ ...trash, children: ["gone"] }, { ...gone, text: "typed" }, node("a")]);
    move([{ ...trash, children: ["gone"] }, gone, node("a"), node("new")]);
    expect(rendered).not.toHaveBeenCalled();
    move([{ ...trash, children: ["gone", "a"] }, gone, node("a"), node("new")]);
    expect(container.textContent).toBe("gone,a");
    move([trash, gone, node("a"), node("new")]);
    expect(container.textContent).toBe("");
  });
});
