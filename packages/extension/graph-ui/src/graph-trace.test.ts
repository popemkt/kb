/**
 * What the page answers of a trace (`traceHere`): the paths it draws where it
 * draws any, else the way the store joins the two and what the graph would
 * have to draw, else that nothing does. And how many connections the store
 * holds of a node beside the ones drawn (`connectionCount`). Every word is a
 * name; an id is never one.
 */
import { describe, expect, it } from "vitest";
import type { WireNode } from "@kb/contracts";
import { decodePerspective, encodeLensConfig, type EdgeKind } from "@kb/graph";
import { connectionCount } from "./graph-connections";
import { traceHere } from "./graph-trace";

const AT = "2026-12-25T00:00:00.000Z";
const node = (id: string, text: string, patch: Partial<WireNode> = {}): WireNode => ({
  id,
  text,
  props: {},
  children: [],
  createdAt: AT,
  updatedAt: AT,
  ...patch,
});
const ref = (v: string) => [{ t: "ref" as const, v }];

/** A gap typed to a rule, a note that mentions both, a page that contains the note, and an unnamed node alone. */
const NODES = [
  node("01FIELD", "rule", { props: { "sys.f.type": ref("sys.field") } }),
  node("01RULE", "Rule 1"),
  node("01GAP", "Chip remove", { props: { "01FIELD": ref("01RULE") } }),
  node("01NOTE", "See [[01RULE]] and [[01GAP]]"),
  node("01PAGE", "Page", { children: ["01NOTE"] }),
  node("01ALONE", ""),
];
const ALL = new Set(NODES.map((n) => n.id));

const drawn = (...ids: string[]) => new Set(ids);

const drawing = (...edgeKinds: EdgeKind[]) =>
  decodePerspective({ id: "lens", text: "Lens", props: encodeLensConfig({ edgeKinds }) }, () => {});

const answer = (
  from: string,
  to: string,
  kinds: EdgeKind[],
  shown: ReadonlySet<string> = new Set([...ALL].filter((id) => id !== "01FIELD")),
) => traceHere(NODES, shown, drawing(...kinds), { from, to });

describe("traceHere", () => {
  it("two nodes a drawn kind joins: the paths, and nothing to add", () => {
    const found = answer("01RULE", "01GAP", ["ref-prop"]);
    expect(found.paths.map((path) => path.nodes)).toEqual([["01RULE", "01GAP"]]);
    expect(found.undrawn).toBeNull();
  });

  it("two nodes only an undrawn kind joins: the way there is, and the kind by its name", () => {
    const found = answer("01RULE", "01GAP", ["child"]);
    expect(found.paths.map((path) => path.nodes)).toEqual([["01RULE", "01GAP"]]);
    expect(found.undrawn).toEqual({ kinds: ["prop:01FIELD"], by: ["rule"] });
    expect(answer("01RULE", "01PAGE", ["ref-prop"]).undrawn).toEqual({
      kinds: ["mention", "child"],
      by: ["a text reference", "containment"],
    });
  });

  it("drawing the kinds it names draws the path", () => {
    const undrawn = answer("01RULE", "01PAGE", ["ref-prop"]).undrawn;
    const redrawn = answer("01RULE", "01PAGE", ["ref-prop", ...(undrawn?.kinds ?? [])]);
    expect(redrawn.paths).not.toEqual([]);
    expect(redrawn.undrawn).toBeNull();
  });

  it("two nodes joined through one the graph leaves out: no kind is missing", () => {
    const found = answer("01RULE", "01PAGE", ["mention", "child"], drawn("01RULE", "01PAGE"));
    expect(found.paths[0]?.nodes).toEqual(["01RULE", "01NOTE", "01PAGE"]);
    expect(found.undrawn).toEqual({ kinds: [], by: [] });
  });

  it("two nodes nothing joins: says so, by their names", () => {
    const found = answer("01RULE", "01ALONE", ["child"]);
    expect(found.paths).toEqual([]);
    expect(found.reason?.message).toBe(
      "Nothing connects Rule 1 and Untitled within 6 steps, not counting system nodes.",
    );
  });
});

describe("connectionCount", () => {
  it("counts what the store holds, however few the view draws", () => {
    // The gap's rule and the note's mention.
    expect(connectionCount(NODES, drawn("01RULE"), drawing("child"), "01RULE")).toBe(2);
    expect(connectionCount(NODES, drawn("01NOTE"), drawing(), "01NOTE")).toBe(3);
    expect(connectionCount(NODES, drawn(), drawing("child"), "01ALONE")).toBe(0);
  });

  it("counts the tag only where the view draws it", () => {
    const tagged = [
      node("01TAG", "todo", { props: { "sys.f.type": ref("sys.tag") } }),
      node("01TODO", "Do it", { props: { "sys.f.type": ref("01TAG") } }),
    ];
    const count = (kind: EdgeKind) => connectionCount(tagged, drawn(), drawing(kind), "01TODO");
    expect(count("child")).toBe(0);
    expect(count("prop:sys.f.type")).toBe(1);
  });
});
