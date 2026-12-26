/**
 * A neighbourhood holds only what it draws: each node it shows is joined to
 * its root by links it draws. How far, and which nodes, is `pictureOf`,
 * whose properties are proved in `graph-picture.test.ts`; here, that the view's
 * extraction is that picture, from any node a person may open it for.
 */
import { describe, expect, it } from "vitest";
import type { WireNode } from "@kb/contracts";
import { extractNeighbourhood } from "./graph-neighbourhood";

const AT = "2026-12-25T00:00:00.000Z";
const node = (id: string, patch: Partial<WireNode> = {}): WireNode => ({
  id,
  text: id,
  props: {},
  children: [],
  createdAt: AT,
  updatedAt: AT,
  ...patch,
});
const ref = (v: string) => [{ t: "ref" as const, v }];

/** A rule, a gap that names it by its rule field, a note that mentions it, and the field itself. */
const NODES = [
  node("f.rule", { text: "rule", props: { "sys.f.type": ref("sys.field") } }),
  node("n.rule", { text: "Rule 1" }),
  node("n.gap", { props: { "f.rule": ref("n.rule") } }),
  node("n.note", { text: "see [[n.rule]], a [[f.rule]]" }),
];
const drawn = (graph: ReturnType<typeof extractNeighbourhood>) => ({
  nodes: graph.nodes.map((n) => n.id),
  links: graph.edges.map((e) => e.kind),
});

describe("extractNeighbourhood", () => {
  it("leaves out a node joined to the root only by a relationship it does not draw", () => {
    expect(
      drawn(extractNeighbourhood(NODES, { root: "n.rule", hops: 2, edges: ["mention"] })),
    ).toEqual({ nodes: ["n.note", "n.rule"], links: ["mention"] });
    expect(
      drawn(extractNeighbourhood(NODES, { root: "n.rule", hops: 1, edges: ["ref-prop"] })),
    ).toEqual({ nodes: ["n.gap", "n.rule"], links: ["prop:f.rule"] });
  });

  it("starts at its root whatever node that is: a field the graph elides is drawn at its centre", () => {
    expect(
      drawn(extractNeighbourhood(NODES, { root: "f.rule", hops: 1, edges: ["mention"] })),
    ).toEqual({ nodes: ["f.rule", "n.note"], links: ["mention"] });
  });
});
