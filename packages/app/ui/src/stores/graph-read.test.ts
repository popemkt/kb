/**
 * Who refers to each of some nodes, as a view asks it of the page
 * (`pageGraph.referrersInto`): right in each state of the graph, with one walk
 * of it (`NodeIndex.referrersOf`) for all that are asked about together.
 */
import { beforeEach, expect, it, vi } from "vitest";
import type { WireNode } from "@kb/contracts";
import { present, SYSTEM_IDS } from "@kb/model";
import { invokeLocal } from "@/session/runtime";
import { pageGraph } from "@/stores/graph-read";
import { useGraphStore } from "@/stores/graph.store";
import { resetOutlineStore } from "@/test-support/outline-store";

const AT = "2026-01-01T00:00:00.000Z";
const { pinnedRoot, refTargetField } = SYSTEM_IDS;
const node = (id: string, text: string, children: string[] = []): WireNode => ({
  id,
  text,
  order: id,
  props: {},
  children,
  createdAt: AT,
  updatedAt: AT,
});

beforeEach(() => {
  resetOutlineStore();
  const nodes = [
    node("n.list", "A list", ["n.a", "n.b"]),
    node("n.a", "a", ["n.a1"]),
    node("n.a1", "a1, of [[n.a]]"),
    node("n.b", "b, after [[n.a1]]"),
    node("n.other", "Another list", ["n.c"]),
    node("n.c", "c, after [[n.b]]"),
    node("n.top", "[[n.c]] and [[n.a]]"),
  ];
  useGraphStore.getState().hydrateFromWire(nodes, 1, "fixtures");
});

const looks = () => vi.spyOn(present(useGraphStore.getState().index, "the index"), "referrersOf");

it("looks once for those asked about together, for no others, and not again", () => {
  const look = looks();
  const into = pageGraph.referrersInto(["n.a", "n.b"]);
  // What is under a node counts for it, and refers to nothing from outside.
  expect([into.get("n.a"), into.get("n.b")]).toEqual([["n.b", "n.top"], ["n.c"]]);
  expect(look.mock.calls.map(([ids]) => [...ids])).toEqual([["n.a", "n.b", "n.a1"]]);
  expect(pageGraph.referrersInto(["n.b"]).get("n.b")).toEqual(["n.c"]);
  expect(look).toHaveBeenCalledTimes(1);
  const others = pageGraph.referrersInto(["n.b", "n.c", "n.top"]);
  expect([others.get("n.b"), others.get("n.c"), others.get("n.top")]).toEqual([
    ["n.c"],
    ["n.top"],
    [],
  ]);
  expect(look.mock.calls.slice(1).map(([ids]) => [...ids])).toEqual([["n.c", "n.top"]]);
});

it("does not count a pin, which goes with its node, but one that says something", () => {
  const { wireNodes, refreshFromWire } = useGraphStore.getState();
  const pin = (id: string, text: string): WireNode => ({
    ...node(id, text),
    props: { [refTargetField]: [{ t: "ref", v: "n.a1" }] },
  });
  const pins = [pin("n.pin", ""), pin("n.said", "my own words")];
  const list = node(
    pinnedRoot,
    "Pinned",
    pins.map(({ id }) => id),
  );
  refreshFromWire([...wireNodes, list, ...pins], 2);
  expect(pageGraph.referrersInto(["n.a"]).get("n.a")).toEqual(["n.b", "n.said", "n.top"]);
});

it("looks again once the graph has moved", async () => {
  expect(pageGraph.referrersInto(["n.b"]).get("n.b")).toEqual(["n.c"]);
  await invokeLocal({ id: "node.update", input: { id: "n.top", text: "[[n.b]] now" } });
  const into = pageGraph.referrersInto(["n.b", "n.a"]);
  expect([into.get("n.b"), into.get("n.a")]).toEqual([["n.c", "n.top"], ["n.b"]]);
});
