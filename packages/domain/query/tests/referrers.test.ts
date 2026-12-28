/**
 * Who would miss a node and what is under it (`referrersInto`): the referrers
 * of each of them, from outside, once.
 */
import { expect, test } from "bun:test";
import { type KbNode, subtreesOf } from "@kb/model";
import { derivedWith, GraphIndex, referrersInto } from "@kb/query";

const node = (id: string, text: string, children: string[] = []): KbNode => ({
  id,
  text,
  children,
  props: {},
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

test("what refers to a node or to one under it, from outside, once and by id", () => {
  const index = new GraphIndex(
    [
      node("plan", "Plan", ["step"]),
      node("step", "after [[plan]]"),
      node("z", "[[plan]]"),
      node("a", "[[step]] of [[plan]]"),
      node("b", "nothing"),
    ],
    { derived: derivedWith({}) },
  );
  const referrers = index.referrersOf(["plan", "step", "b"]);
  const of = (id: string) => referrersInto(referrers, subtreesOf(index.stored, [id]));
  expect(of("plan")).toEqual(["a", "z"]);
  // The parent of a node asked about alone is outside it.
  expect(of("step")).toEqual(["a"]);
  expect(of("b")).toEqual([]);
  // One nobody asked about is not taken for one nothing refers to.
  expect(() => of("a")).toThrow();
});
