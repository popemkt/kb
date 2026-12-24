/**
 * The picture a lens draws of its node set, as properties over generated
 * graphs: a hop bound keeps exactly the nodes whose way to the focus it
 * draws, and the node cap leaves a picture that still shows how its nodes
 * are connected.
 */
import { describe, expect, test } from "vitest";
import fc from "fast-check";
import { adjacencyOf, collectEdges, type EdgeKind, type LensSource } from "@kb/graph";
import { pictureOf, type Picture } from "./graph-picture";

/** A node with no text, props or children unless given. */
const node = (partial: Pick<LensSource, "id"> & Partial<LensSource>): LensSource => ({
  text: partial.id,
  props: {},
  children: [],
  ...partial,
});

const TAGS = ["t0", "t1", "t2"];
const FIELD = "prop:field.influences";

/** Nodes that contain, mention, influence and are tagged with one another, any way round, cycles included. */
const stores = fc.integer({ min: 1, max: 14 }).chain((size) => {
  const ids = Array.from({ length: size }, (_, i) => `n${i}`);
  const some = fc.uniqueArray(fc.constantFrom(...ids, ...TAGS), { maxLength: 3 });
  return fc
    .tuple(
      ...ids.map((id) =>
        fc
          .record({ children: some, mentions: some, influences: some, tags: some })
          .map(({ children, mentions, influences, tags }) =>
            node({
              id,
              text: mentions.map((to) => `[[${to}]]`).join(" "),
              children,
              props: {
                "field.influences": influences.map((v) => ({ t: "ref" as const, v })),
                "sys.f.type": tags.map((v) => ({ t: "ref" as const, v })),
              },
            }),
          ),
      ),
    )
    .map((made): LensSource[] => [...made, ...TAGS.map((id) => node({ id }))]);
});

const kinds = fc.uniqueArray(
  fc.constantFrom<EdgeKind>("mention", "child", "ref-prop", FIELD, "prop:sys.f.type"),
  { minLength: 1 },
);

/** How far each node of `drawn` is from `root` along the edges it draws. */
function drawnDistances(drawn: Picture, root: string): Map<string, number> {
  const adjacency = adjacencyOf(drawn.edges);
  const away = new Map([[root, 0]]);
  const queue = [root];
  for (let at = queue.shift(); at !== undefined; at = queue.shift())
    for (const next of adjacency.get(at)?.keys() ?? [])
      if (!away.has(next)) {
        away.set(next, (away.get(at) ?? 0) + 1);
        queue.push(next);
      }
  return away;
}

/** The picture of a whole store under `lens`, over the edges of `drawn` kinds. */
function picture(
  nodes: readonly LensSource[],
  drawn: readonly EdgeKind[],
  lens: { focus?: string; hops?: number; maxNodes?: number },
): Picture {
  const ids = new Set(nodes.map((n) => n.id));
  return pictureOf(ids, collectEdges(nodes, ids, new Set(drawn)), {
    focus: lens.focus ?? null,
    hops: lens.hops ?? null,
    maxNodes: lens.maxNodes ?? 500,
  });
}

describe("a picture bounded to a focus", () => {
  test("every node but the focus has a drawn way to it of at most `hops`, whatever the cap", () => {
    fc.assert(
      fc.property(
        stores,
        kinds,
        fc.integer({ min: 1, max: 4 }),
        fc.integer({ min: 1, max: 20 }),
        (nodes, drawn, hops, maxNodes) => {
          const seen = picture(nodes, drawn, { focus: "n0", hops, maxNodes });
          const away = drawnDistances(seen, "n0");
          for (const id of seen.nodes) expect(away.get(id) ?? Infinity).toBeLessThanOrEqual(hops);
          expect(seen.nodes.has("n0")).toBe(true);
          expect(seen.nodes.size).toBeLessThanOrEqual(maxNodes);
        },
      ),
    );
  });

  test("it leaves out no node that near, unless the cap does, and says how many that was", () => {
    fc.assert(
      fc.property(
        stores,
        kinds,
        fc.integer({ min: 1, max: 4 }),
        fc.integer({ min: 1, max: 20 }),
        (nodes, drawn, hops, maxNodes) => {
          const away = drawnDistances(picture(nodes, drawn, {}), "n0");
          const near = [...away].filter(([, distance]) => distance <= hops);
          const seen = picture(nodes, drawn, { focus: "n0", hops, maxNodes });
          expect(seen.nodes.size + seen.dropped).toBe(near.length);
          expect(seen.nodes.size).toBe(Math.min(near.length, maxNodes));
        },
      ),
    );
  });

  test("a way that changes direction is walked: two mentions of one node are two hops apart", () => {
    const nodes = [
      node({ id: "a", text: "[[b]]" }),
      node({ id: "b" }),
      node({ id: "c", text: "[[b]]" }),
    ];
    expect([...picture(nodes, ["mention"], { focus: "a", hops: 2 }).nodes]).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect([...picture(nodes, ["mention"], { focus: "a", hops: 1 }).nodes]).toEqual(["a", "b"]);
  });

  test("a focus that is not of the set draws nothing", () => {
    const seen = picture([node({ id: "a" })], ["child"], { focus: "gone", hops: 1 });
    expect([...seen.nodes]).toEqual([]);
  });
});

describe("a picture over its node cap", () => {
  test("every node kept is joined to another kept, unless nothing joins it or it stands alone", () => {
    fc.assert(
      fc.property(stores, kinds, fc.integer({ min: 2, max: 10 }), (nodes, drawn, maxNodes) => {
        const whole = picture(nodes, drawn, {});
        const seen = picture(nodes, drawn, { maxNodes });
        expect(seen.nodes.size).toBe(Math.min(nodes.length, maxNodes));
        expect(seen.nodes.size + seen.dropped).toBe(nodes.length);
        const joined = new Set(seen.edges.flatMap((edge) => [edge.source, edge.target]));
        const joinable = new Set(whole.edges.flatMap((edge) => [edge.source, edge.target]));
        const alone = [...seen.nodes].filter((id) => joinable.has(id) && !joined.has(id));
        // Only the last part begun may have been cut at its first node.
        expect(alone.length).toBeLessThanOrEqual(1);
      }),
    );
  });

  test("with more tags than the cap, the hubs it keeps are drawn with nodes they join", () => {
    const tags = Array.from({ length: 12 }, (_, i) => `tag${i}`);
    const nodes = tags.flatMap((tag) => [
      node({ id: tag }),
      ...Array.from({ length: 5 }, (_, i) =>
        node({ id: `${tag}.${i}`, props: { "sys.f.type": [{ t: "ref", v: tag }] } }),
      ),
    ]);
    const seen = picture(nodes, ["prop:sys.f.type"], { maxNodes: 12 });
    // Two hubs with their five nodes each, not twelve hubs and no line.
    expect([...seen.nodes].filter((id) => tags.includes(id))).toHaveLength(2);
    expect(seen.edges).toHaveLength(10);
    expect(seen.dropped).toBe(60);
  });
});
