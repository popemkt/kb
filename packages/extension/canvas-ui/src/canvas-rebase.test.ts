import { describe, expect, test } from "vitest";
import {
  parseCanvasDoc,
  type CanvasDoc,
  type CanvasEdge,
  type CanvasNode,
  type CanvasTextNode,
} from "@kb/canvas";
import { rebaseCanvasDoc } from "./canvas-rebase.ts";

const item = (id: string, x = 0): CanvasTextNode => ({
  id,
  type: "text",
  text: id,
  x,
  y: 0,
  width: 10,
  height: 10,
});
const edge = (id: string, fromNode: string, toNode: string): CanvasEdge => ({
  id,
  fromNode,
  toNode,
});
const doc = (nodes: CanvasNode[], edges: CanvasEdge[] = []): CanvasDoc => ({ nodes, edges });
const ids = ({ nodes }: CanvasDoc) => nodes.map(({ id }) => id);

const base = doc([item("a"), item("b"), item("c")], [edge("ab", "a", "b")]);

describe("two edits of one canvas that met", () => {
  test("each keeps what it moved, added and removed", () => {
    const mine = doc([item("a", 50), item("b"), item("mine")], [edge("ab", "a", "b")]);
    const theirs = doc(
      [item("a"), item("b", 70), item("c"), item("theirs")],
      [edge("ab", "a", "b"), edge("theirs", "a", "theirs")],
    );
    const met = rebaseCanvasDoc(base, mine, theirs);
    expect(met.nodes).toEqual([item("a", 50), item("b", 70), item("theirs"), item("mine")]);
    expect(met.edges.map(({ id }) => id)).toEqual(["ab", "theirs"]);
  });

  test("what one removed and the other changed stays", () => {
    const mine = doc([item("a"), item("b", 1)]);
    const theirs = doc([item("a"), item("c", 2)]);
    expect(rebaseCanvasDoc(base, mine, theirs).nodes).toEqual([
      item("a"),
      item("c", 2),
      item("b", 1),
    ]);
  });

  test("an item both changed keeps each property as the one who changed it left it", () => {
    const mine = doc([{ ...item("a", 1), color: "2" }]);
    const theirs = doc([{ ...item("a", 2), text: "rewritten", width: 90, z: 5 }]);
    expect(rebaseCanvasDoc(doc([item("a")]), mine, theirs).nodes).toEqual([
      { ...item("a", 1), color: "2", text: "rewritten", width: 90, z: 5 },
    ]);
    // And one that was taken off it is off it.
    const plain = rebaseCanvasDoc(doc([{ ...item("a"), color: "2" }]), doc([item("a")]), theirs);
    expect(plain.nodes).toEqual([{ ...item("a", 2), text: "rewritten", width: 90, z: 5 }]);
  });

  test.each([
    { was: "a list", mine: "a list: milk", theirs: "a long list", met: "a long list: milk" },
    { was: "a list", mine: "my list", theirs: "a list, late", met: "my list, late" },
    { was: "a", mine: "a mine", theirs: "a theirs", met: "a theirs mine" },
    { was: "", mine: "mine", theirs: "theirs", met: "theirsmine" },
    { was: "same", mine: "same too", theirs: "same too", met: "same too" },
    { was: "old", mine: "my own", theirs: "theirs now", met: "theirs now\nmy own" },
    { was: "keep this", mine: "", theirs: "keep all this", met: "keep all this" },
    { was: "keep this", mine: "keep all this", theirs: "", met: "keep all this" },
  ])("words both wrote keep both: $mine, $theirs", ({ was, mine, theirs, met }) => {
    const of = (text: string) => doc([{ ...item("a"), text }]);
    expect(rebaseCanvasDoc(of(was), of(mine), of(theirs))).toEqual(of(met));
    const edgeOf = (label: string) => doc(base.nodes, [{ ...edge("ab", "a", "b"), label }]);
    expect(rebaseCanvasDoc(edgeOf(was), edgeOf(mine), edgeOf(theirs))).toEqual(edgeOf(met));
  });

  test("an edge goes with the item it joined", () => {
    const mine = doc([item("b"), item("c")]);
    const theirs = doc([...base.nodes], [edge("ab", "a", "b"), edge("ac", "a", "c")]);
    const met = rebaseCanvasDoc(base, mine, theirs);
    expect(ids(met)).toEqual(["b", "c"]);
    expect(met.edges).toEqual([]);
  });

  test("an edit that restacked keeps its order, over items it did not know", () => {
    const mine = doc([item("c"), item("a"), item("b")]);
    const theirs = doc([...base.nodes, item("theirs")]);
    expect(ids(rebaseCanvasDoc(base, mine, theirs))).toEqual(["c", "a", "b", "theirs"]);
  });

  test("a record is told by what it says, in whatever order it says it", () => {
    const { id, type, ...rest } = item("a");
    const mine = doc([{ ...rest, type, id }, item("mine")]);
    const theirs = doc([{ ...item("a", 7), text: "theirs" }]);
    expect(rebaseCanvasDoc(doc([item("a")]), mine, theirs).nodes).toEqual([
      ...theirs.nodes,
      item("mine"),
    ]);
  });

  test("an edit of a document nobody else changed is that edit", () => {
    const mine = doc([item("a", 5), item("new")]);
    expect(rebaseCanvasDoc(base, mine, base)).toEqual(mine);
    expect(rebaseCanvasDoc(base, base, mine)).toEqual(mine);
  });

  test("what kb does not read of the other's document is kept", () => {
    const theirs = parseCanvasDoc(
      JSON.stringify({ nodes: [...base.nodes, { id: "odd" }], edges: [], plugin: { on: true } }),
    );
    const met = rebaseCanvasDoc(base, doc([item("a", 9)]), theirs);
    expect(met.unread).toEqual(theirs.unread);
    expect(met.extra).toEqual({ plugin: { on: true } });
  });
});
