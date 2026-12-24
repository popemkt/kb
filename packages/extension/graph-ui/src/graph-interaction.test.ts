import { describe, expect, it } from "vitest";
import {
  graphEmphasisAlpha,
  graphNeighborhood,
  mayBeNamed,
  namedMatches,
  type GraphEmphasis,
} from "./graph-interaction";

const IDS = ["a", "b", "c", "d"];
/** Which of `IDS` are lit; the rest are dimmed, never gone. */
const lit = (state: GraphEmphasis, neighborhood: Set<string> | null = null): string[] => {
  const alphas = IDS.map((id) => graphEmphasisAlpha(id, state, neighborhood));
  expect(alphas.every((alpha) => alpha === 1 || alpha === 0.2)).toBe(true);
  return IDS.filter((_, i) => alphas[i] === 1);
};

describe("graph emphasis", () => {
  it("nothing asked for lights everything, and a search that matches nothing lights nothing", () => {
    expect(lit({})).toEqual(IDS);
    expect(lit({ highlightIds: new Set() })).toEqual([]);
  });

  it("retains every relationship carrier in the selected neighbourhood", () => {
    const neighborhood = graphNeighborhood("a", [
      { source: "a", target: "b", kind: "child", weight: 1 },
      { source: "c", target: "a", kind: "ref-prop", weight: 1 },
    ]);
    expect(neighborhood).toEqual(new Set(["a", "b", "c"]));
    expect(lit({ selectedNodeId: "a" }, neighborhood)).toEqual(["a", "b", "c"]);
  });

  it("a selection is lit with its neighbours beside a search's matches: neither dims the other", () => {
    const state = { selectedNodeId: "a", highlightIds: new Set(["a", "d"]) };
    expect(lit(state, new Set(["a", "b"]))).toEqual(["a", "b", "d"]);
    // Where a renderer has no neighbourhood to light (areas), the selection itself still is.
    expect(lit({ selectedNodeId: "a", highlightIds: new Set(["d"]) })).toEqual(["a", "d"]);
  });

  it("the legend's filter leaves out what anything else asks for", () => {
    const state = { selectedNodeId: "a", highlightIds: new Set(["d"]), filterIds: new Set(["b"]) };
    expect(lit(state, new Set(["a", "b"]))).toEqual(["b"]);
  });

  it("a trace lights its whole paths, not only what is beside the node picked last", () => {
    const state = { selectedNodeId: "c", traceIds: new Set(["a", "b", "c"]) };
    expect(lit(state, new Set(["b", "c"]))).toEqual(["a", "b", "c"]);
  });
});

describe("what a search names", () => {
  it("is its first twelve matches, best first; none while nothing is searched for", () => {
    const highlightIds = new Set(Array.from({ length: 20 }, (_, i) => `m${i}`));
    expect([...(namedMatches({ highlightIds }) ?? [])]).toEqual([...highlightIds].slice(0, 12));
    expect(namedMatches({})).toBeNull();
  });

  it("leaves the names of the selection and its neighbours, and quiets the other matches", () => {
    const state = { selectedNodeId: "a", highlightIds: new Set(["c", "d"]) };
    const named = (id: string) => mayBeNamed(id, state, new Set(["c"]), new Set(["a", "b"]));
    expect(IDS.filter(named)).toEqual(["a", "b", "c"]);
    expect(IDS.filter((id) => mayBeNamed(id, {}, null, null))).toEqual(IDS);
  });
});
