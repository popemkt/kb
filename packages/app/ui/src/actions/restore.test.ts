/**
 * Undo's inverse (DESIGN-UI.md → "Undo/redo is action-level"):
 * `restoreInvocations` answers the actions that take the graph from one
 * state back to another, for each kind of edit an undo reverses.
 */
import { describe, expect, it } from "vitest";
import type { WireNode } from "@kb/contracts";
import { restoreInvocations } from "@/actions/restore";

const AT = "2026-01-01T00:00:00.000Z";

const wire = (id: string, children: string[] = [], order?: string): WireNode => ({
  id,
  text: id,
  props: {},
  children,
  ...(order === undefined ? {} : { order }),
  createdAt: AT,
  updatedAt: AT,
});

describe("restoreInvocations", () => {
  it("takes an added node back out", () => {
    const before = [wire("root", ["a"]), wire("a")];
    const after = [wire("root", ["a", "b"]), wire("a"), wire("b")];
    expect(restoreInvocations(after, before)).toEqual([
      { id: "node.delete", input: { id: "b" } },
      { id: "node.update", input: { id: "root", text: "root", parent: null, position: 0 } },
    ]);
  });

  it("puts a deleted subtree back, shallowest first, at its places", () => {
    const before = [wire("root", ["a", "b"]), wire("a"), wire("b", ["c"]), wire("c")];
    const after = [wire("root", ["a"]), wire("a")];
    expect(restoreInvocations(after, before)).toEqual([
      { id: "node.add", input: { id: "b", text: "b", props: [], parent: "root", position: 1 } },
      { id: "node.add", input: { id: "c", text: "c", props: [], parent: "b", position: 0 } },
      { id: "node.update", input: { id: "root", text: "root", parent: null, position: 0 } },
    ]);
  });

  it("puts deleted siblings back left to right", () => {
    const before = [wire("root", ["a", "b", "c"]), wire("a"), wire("b"), wire("c")];
    const after = [wire("root", ["a"]), wire("a")];
    expect(restoreInvocations(after, before)).toEqual([
      { id: "node.add", input: { id: "b", text: "b", props: [], parent: "root", position: 1 } },
      { id: "node.add", input: { id: "c", text: "c", props: [], parent: "root", position: 2 } },
      { id: "node.update", input: { id: "root", text: "root", parent: null, position: 0 } },
    ]);
  });

  it("moves a moved node back, and leaves the siblings it passed", () => {
    const before = [wire("p", ["a", "x", "b"]), wire("q", []), wire("a"), wire("x"), wire("b")];
    const after = [wire("p", ["a", "b"]), wire("q", ["x"]), wire("a"), wire("x"), wire("b")];
    expect(restoreInvocations(after, before)).toEqual([
      { id: "node.update", input: { id: "p", text: "p", parent: null, position: 0 } },
      { id: "node.update", input: { id: "q", text: "q", parent: null, position: 1 } },
      { id: "node.update", input: { id: "x", text: "x", parent: "p", position: 1 } },
    ]);
  });

  it("has nothing to restore when only a rank changed", () => {
    const before = [wire("root", ["a", "b"]), wire("a", [], "a0"), wire("b", [], "a1")];
    const after = [wire("root", ["a", "b"]), wire("a", [], "a0"), wire("b", [], "a5")];
    expect(restoreInvocations(after, before)).toEqual([]);
  });

  it("places a root by the outline's order, not the array's", () => {
    const before = [wire("r3", [], "a2"), wire("r1", [], "a0"), wire("r2", [], "a1")];
    const after = [wire("r3", [], "a2"), wire("r1", [], "a0")];
    expect(restoreInvocations(after, before)).toEqual([
      { id: "node.add", input: { id: "r2", text: "r2", props: [], parent: null, position: 1 } },
    ]);
  });

  it("counts a child id that names no node in the other state as a sibling there", () => {
    const before = [wire("p", ["x", "y"]), wire("x"), wire("y")];
    const after = [wire("p", ["x", "y"]), wire("y")];
    expect(restoreInvocations(before, after)).toEqual([
      { id: "node.delete", input: { id: "x" } },
      { id: "node.update", input: { id: "y", text: "y", parent: "p", position: 0 } },
    ]);
  });

  it("places a child listed twice by its first entry", () => {
    const before = [wire("p", ["a", "a", "b"]), wire("a"), wire("b")];
    const after = [wire("p", ["a", "b"]), wire("a"), wire("b")];
    expect(restoreInvocations(before, after)).toEqual([
      { id: "node.update", input: { id: "p", text: "p", parent: null, position: 0 } },
      { id: "node.update", input: { id: "b", text: "b", parent: "p", position: 1 } },
    ]);
  });
});
