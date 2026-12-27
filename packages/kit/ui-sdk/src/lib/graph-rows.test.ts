/**
 * The versions of a graph's rows over a long session: a version reads as it
 * did however much is written after it, and whoever holds one holds no
 * snapshot but its own.
 */
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import type { WireNode } from "@kb/contracts";
import { SYSTEM_IDS } from "@kb/model";
import { GraphProjection } from "./graph-projection";
import { changedRows } from "./graph-rows";
import type { NodeMap } from "./types";

const AT = "2026-01-01T00:00:00.000Z";
const node = (id: string, text: string): WireNode => ({
  id,
  text,
  props: {},
  children: [],
  createdAt: AT,
  updatedAt: AT,
});

/** The snapshots of a row typed in, one a character; the other row is never touched. */
const typed = (count: number): WireNode[][] => {
  const still = node("n.still", "still");
  return Array.from({ length: count }, (_, i) => [node("n.typed", String(i)), still]);
};

/** `row` with `ids` as its tags. */
const tagged = (row: WireNode, ...ids: string[]): WireNode => ({
  ...row,
  props: { ...row.props, [SYSTEM_IDS.typeField]: ids.map((v) => ({ t: "ref", v })) },
});

/** The tag chips of the row `n.both`, each with its state. */
const chips = (rows: NodeMap) =>
  rows.get("n.both")?.tags.map(({ name, state }) => `${name} ${state}`);

describe("a row's tag chips", () => {
  it("say whether each tag is in Trash, from the write that moves it there or back", () => {
    const trash = node(SYSTEM_IDS.trash, "Trash");
    const [idea, plan] = [
      tagged(node("t.idea", "idea"), SYSTEM_IDS.tag),
      tagged(node("t.plan", "plan"), SYSTEM_IDS.tag),
    ];
    const both = tagged(node("n.both", "both"), "t.idea", "t.plan");
    const other = tagged(node("n.other", "other"), "t.plan");
    const projection = new GraphProjection();
    const holding = (...children: string[]) =>
      projection.carry([{ ...trash, children }, idea, plan, both, other]);
    const before = holding();
    expect(chips(before)).toEqual(["idea live", "plan live"]);
    const after = holding("t.idea");
    expect(chips(after)).toEqual(["idea trashed", "plan live"]);
    // A row of no tag that moved is the row it was.
    expect(after.get("n.other")).toBe(before.get("n.other"));
    expect(chips(holding())).toEqual(["idea live", "plan live"]);
  });
});

describe("a version of the rows", () => {
  it("reads as it did after any number of writes, and says what changed while its table lasts", () => {
    const projection = new GraphProjection();
    const [first, second, ...rest] = typed(2500).map((wire) => projection.carry(wire));
    const last = rest.at(-1);
    if (first === undefined || second === undefined || last === undefined) throw new Error("none");
    expect(first.get("n.typed")?.text).toBe("0");
    expect([...second].map(([, row]) => row.text)).toEqual(["Home", "1", "still"]);
    expect(last.get("n.typed")?.text).toBe("2499");
    expect(last.get("n.still")).toBe(first.get("n.still"));
    expect(changedRows(first, second)?.map((row) => row.id)).toEqual(["n.typed"]);
    expect(changedRows(first, last)).toBeNull();
  });

  it("keeps no later snapshot alive", async () => {
    setFlagsFromString("--expose-gc");
    const collect: unknown = runInNewContext("gc");
    if (typeof collect !== "function") throw new Error("no collector to ask");
    const projection = new GraphProjection();
    const first = projection.carry(typed(1)[0] ?? []);
    const later = typed(50).map((wire) => {
      projection.carry(wire);
      return new WeakRef(wire);
    });
    // A weak reference holds its value until the job that read it ends.
    await new Promise((done) => setTimeout(done, 0));
    collect();
    expect(first.get("n.typed")?.text).toBe("0");
    expect(later.filter((wire) => wire.deref() !== undefined)).toHaveLength(1);
  });
});
