/**
 * Undo's inverse over real commits (DESIGN-UI.md → "Undo/redo is
 * action-level"): what a commit says it could change is enough to write its
 * inverse, so the inverse is the one the whole graphs give, and making it
 * gives back the graph the commit was made on.
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { WireNode } from "@kb/contracts";
import { extensionNodeId, SYSTEM_IDS } from "@kb/model";
import { restoreInvocations } from "@/actions/restore";
import { commitLocal, invokeLocal, type LocalCommitChange } from "@/session/runtime";
import { useGraphStore } from "@/stores/graph.store";
import { resetOutlineStore } from "@/test-support/outline-store";

const AT = "2026-01-01T00:00:00.000Z";

const node = (
  id: string,
  order: string,
  children: string[] = [],
  props: WireNode["props"] = {},
): WireNode => ({
  id,
  text: id,
  props,
  children,
  order,
  createdAt: AT,
  updatedAt: AT,
});
const str = (v: string) => ({ t: "str" as const, v });

/** What a later kb wrote beside the keys this one knows. */
const LATER = { later: { by: "a newer kb" } };

const CORE = extensionNodeId("core");

/**
 * Three roots, one two rows deep, each group ranked, and a value one row
 * holds in the field `f`, with what a later kb wrote of the row and of the
 * value; and a Trash with nothing in it.
 */
const START: readonly WireNode[] = [
  node("a", "a", ["a1", "a2", "a3"]),
  node("a1", "a", ["a11", "a12"]),
  node("a11", "a"),
  node("a12", "b"),
  { ...node("a2", "b", [], { f: [{ ...str("held"), ...LATER }] }), ...LATER },
  node("a3", "c"),
  node("b", "b", ["b1"]),
  node("b1", "a"),
  node("c", "c"),
  node("f", "d"),
  node(SYSTEM_IDS.trash, "e"),
];

/** Start again, with deletes going to Trash or not. */
function seed(trashOn: boolean): void {
  resetOutlineStore();
  const core = node(CORE, "f", [], {
    [SYSTEM_IDS.trashEnabledField]: [{ t: "bool", v: trashOn }],
  });
  useGraphStore.getState().hydrateFromWire(structuredClone([...START, core]), 1, "fixtures");
}

const wire = (): WireNode[] => useGraphStore.getState().wireNodes;

/** The graph: each node with every key it has, and the order of the roots; ranks and the stamp of a node's last write left out. */
function graph(): unknown {
  const nodes = wire();
  const listed = new Set(nodes.flatMap((one) => one.children));
  return {
    top: nodes
      .filter((one) => !listed.has(one.id))
      .toSorted((x, y) => ((x.order ?? "") < (y.order ?? "") ? -1 : 1))
      .map((one) => one.id),
    nodes: Object.fromEntries(
      nodes.map(({ order: _order, updatedAt: _updatedAt, ...one }) => [one.id, one]),
    ),
  };
}

const place = fc.record({
  parent: fc.option(fc.constantFrom(...START.map((one) => one.id))),
  position: fc.nat(4),
});

/** One write a person makes: a text, a value, a place, a text and a place, a new row somewhere, or a row deleted with what is under it. */
const write = fc.oneof(
  fc.record({ kind: fc.constant("text" as const), at: fc.nat(), text: fc.string() }),
  fc.record({
    kind: fc.constant("value" as const),
    at: fc.nat(),
    value: fc.string({ minLength: 1 }),
  }),
  fc.record({ kind: fc.constant("move" as const), at: fc.nat(), place }),
  fc.record({ kind: fc.constant("both" as const), at: fc.nat(), text: fc.string(), place }),
  fc.record({ kind: fc.constant("add" as const), place }),
  fc.record({ kind: fc.constant("delete" as const), at: fc.nat() }),
);

type Write = typeof write extends fc.Arbitrary<infer T> ? T : never;

function actionOf(made: Write, serial: number): { id: string; input: unknown } {
  if (made.kind === "add") {
    const id = `new${String(serial)}`;
    return { id: "node.add", input: { id, text: id, props: [], ...made.place } };
  }
  const rows = wire();
  const id = rows[made.at % rows.length]?.id;
  if (made.kind === "delete") {
    return { id: "node.delete", input: { id } };
  }
  if (made.kind === "value") {
    return { id: "node.update", input: { id, setProps: [{ field: "f", value: str(made.value) }] } };
  }
  const text = made.kind === "move" ? {} : { text: made.text };
  const put = made.kind === "text" ? {} : made.place;
  return { id: "node.update", input: { id, ...text, ...put } };
}

const inverse = (commits: readonly LocalCommitChange[]) =>
  commits.toReversed().flatMap(({ before, after }) => restoreInvocations(after, before, "undo"));

const sorted = (actions: ReturnType<typeof inverse>): string[] =>
  actions.map((action) => JSON.stringify(action)).toSorted();

async function make(actions: ReturnType<typeof inverse>): Promise<void> {
  for (const action of actions) {
    expect((await invokeLocal(action)).status).toBe("succeeded");
  }
}

const runs = fc.array(write, { minLength: 1, maxLength: 6 });

describe("a commit's inverse", () => {
  it("is what the whole graphs give, and gives back the graph it was made on", async () => {
    await fc.assert(
      fc.asyncProperty(runs, fc.boolean(), async (run, trashOn) => {
        seed(trashOn);
        const inverses: ReturnType<typeof inverse>[] = [];
        const began = graph();
        for (const [serial, made] of run.entries()) {
          const before = wire();
          // A place inside itself, or under a row gone since, is refused and changes nothing.
          const { commits } = await commitLocal(actionOf(made, serial));
          if (commits.length === 0) continue;
          expect(commits).toHaveLength(1);
          const undo = inverse(commits);
          expect(sorted(undo)).toEqual(sorted(restoreInvocations(wire(), before, "undo")));
          inverses.unshift(undo);
        }
        await make(inverses.flat());
        expect(graph()).toEqual(began);
      }),
      { numRuns: 40 },
    );
  });

  it("holds a text edit's row alone, and the rows above it", async () => {
    seed(false);
    const { commits } = await commitLocal({ id: "node.update", input: { id: "a11", text: "x" } });
    expect(commits.map(({ before }) => before.map((one) => one.id))).toEqual([["a11", "a1", "a"]]);
  });

  it("leaves a row where someone has moved it since its text was edited", async () => {
    seed(false);
    const { commits } = await commitLocal({ id: "node.update", input: { id: "a2", text: "x" } });
    await invokeLocal({ id: "node.update", input: { id: "a2", parent: "b", position: 0 } });
    await make(inverse(commits));
    const rows = new Map(wire().map((one) => [one.id, one]));
    expect(rows.get("a2")?.text).toBe("a2");
    expect(rows.get("b")?.children).toEqual(["a2", "b1"]);
  });
});
