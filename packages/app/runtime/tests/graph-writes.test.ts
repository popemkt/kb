/**
 * `GraphWrites` (`@kb/contracts`) is core's write path as the port a family's
 * action writes through, and `kbRuntimeLayer` is its one binding (DESIGN.md →
 * Extension families). These are its promises, held over that binding: a
 * commit is one recorded transaction the session reads at once, a
 * transaction the graph refuses writes nothing, inside a call the commit is
 * decided as part of that call, and a plan is planned again over a store
 * that moved, so a write made in between is never lost. They are the port's
 * promises, not a backend's, so they hold over every store backend.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Schema } from "effect";
import { GraphWrites, type GraphWritesPort, type KbContext } from "@kb/contracts";
import { IndexedNodes, present, type DomainError, type KbNode } from "@kb/model";
import { persist } from "@kb/test-kit";
import { kbRuntimeLayer } from "../src/layers.ts";
import { bunFileSystemLayer } from "../src/platform.ts";
import { openKb } from "../src/session.ts";
import { STORE_BACKENDS, createStore } from "../src/store-selection.ts";

const AT = "2026-10-04T00:00:00.000Z";

function plainNode(id: string, text: string, children: string[] = []): KbNode {
  return { id, text, props: {}, children, createdAt: AT, updatedAt: AT };
}

/** A family's refusal in its own words, as a plan may raise one. */
class Refused extends Schema.TaggedError<Refused>()("Test/Refused", { why: Schema.String }) {}

/** Run `use` against the `GraphWrites` the runtime binds for `ctx`. */
function withWrites<A, E>(
  ctx: KbContext,
  use: (writes: GraphWritesPort) => Effect.Effect<A, E>,
): Promise<A> {
  return Effect.runPromise(
    Effect.gen(function* () {
      return yield* use(yield* GraphWrites);
    }).pipe(Effect.provide(kbRuntimeLayer(ctx))),
  );
}

/** The DomainError `use` fails with. */
function failureOf<A>(
  ctx: KbContext,
  use: (writes: GraphWritesPort) => Effect.Effect<A, DomainError>,
): Promise<DomainError> {
  return withWrites(ctx, (writes) => Effect.flip(use(writes)));
}

describe.each([...STORE_BACKENDS])(
  "GraphWrites, as kbRuntimeLayer binds it, over a %s store",
  (backend) => {
    let root: string;
    beforeEach(async () => {
      root = await mkdtemp(join(tmpdir(), "kb-graph-writes-"));
      await Effect.runPromise(createStore(root, backend).pipe(Effect.provide(bunFileSystemLayer)));
    });
    afterEach(async () => {
      await rm(root, { recursive: true, force: true });
    });

    test("a commit is one recorded transaction, read at once and after a reopen", async () => {
      const ctx = await openKb(root);
      const head = ctx.log.head;
      const tx = {
        upserts: [plainNode("n.parent", "parent", ["n.child"]), plainNode("n.child", "child")],
        deletes: [],
      };
      await withWrites(ctx, (writes) => writes.commit(() => Effect.succeed(tx)));
      expect(ctx.index.getNode("n.child")?.text).toBe("child");
      expect(ctx.log.head).toBe(head + 1);
      const reopened = await openKb(root);
      expect(present(reopened.index.getNode("n.parent"), "parent").children).toEqual(["n.child"]);
    });

    test("a transaction the graph refuses is refused whole, and writes nothing", async () => {
      const ctx = await openKb(root);
      const head = ctx.log.head;
      const broken = plainNode("n.orphan-parent", "parent", ["n.nowhere"]);
      const failure = await failureOf(ctx, (writes) =>
        writes.commit(() => Effect.succeed({ upserts: [broken], deletes: [] })),
      );
      expect(failure.code).toBe("invalid_input");
      expect(ctx.index.getNode("n.orphan-parent")).toBeUndefined();
      expect(ctx.log.head).toBe(head);
    });

    test("a plan's refusal in its own words is the commit's failure, as raised, and writes nothing", async () => {
      const ctx = await openKb(root);
      const head = ctx.log.head;
      const failure = await withWrites(ctx, (writes) =>
        Effect.flip(writes.commit(() => Effect.fail(new Refused({ why: "not today" })))),
      );
      expect(failure).toBeInstanceOf(Refused);
      expect(ctx.log.head).toBe(head);
    });

    test("a plan is planned again over a store that moved, so the write in between is kept", async () => {
      const ctx = await openKb(root);
      await withWrites(ctx, (writes) =>
        writes.commit(() =>
          Effect.succeed({ upserts: [plainNode("n.target", "target", [])], deletes: [] }),
        ),
      );
      const other = await openKb(root);
      let plans = 0;
      await withWrites(ctx, (writes) =>
        writes.commit((stored) =>
          Effect.gen(function* () {
            plans += 1;
            const target = present(stored.get("n.target"), "the target");
            // Another process renames the node after this plan read it.
            if (plans === 1) {
              yield* Effect.promise(() =>
                persist(other, { upserts: [{ ...target, text: "renamed" }], deletes: [] }),
              );
            }
            return {
              upserts: [{ ...target, props: { "n.mark": [{ t: "str", v: "x" }] } }],
              deletes: [],
            };
          }),
        ),
      );
      expect(plans).toBe(2);
      const reopened = present((await openKb(root)).index.getNode("n.target"), "the target");
      expect(reopened.text).toBe("renamed");
      expect(reopened.props["n.mark"]).toEqual([{ t: "str", v: "x" }]);
    });

    test("a plan that waited while its own session committed read two states: its answer is dropped, a refusal too, and it is planned again", async () => {
      const ctx = await openKb(root);
      const target = plainNode("n.target", "target");
      await persist(ctx, { upserts: [target], deletes: [] });
      const rename = (text: string) =>
        persist(ctx, { upserts: [{ ...target, text }], deletes: [] });
      const seen: string[] = [];
      await withWrites(ctx, (writes) =>
        writes.commit((stored) =>
          Effect.gen(function* () {
            const graph = IndexedNodes.over(stored);
            seen.push(present(graph.get("n.target"), "the target").text);
            if (seen.length === 1) {
              yield* Effect.promise(() => rename("renamed"));
              // The graph is over a state that is gone, so this read throws.
              seen.push(present(graph.get("n.target"), "the target").text);
            }
            if (seen.length === 2) {
              yield* Effect.promise(() => rename("renamed again"));
              return yield* new Refused({ why: "decided on what is gone" });
            }
            const held = present(graph.get("n.target"), "the target");
            return { upserts: [{ ...held, text: `${held.text}, marked` }], deletes: [] };
          }),
        ),
      );
      expect(seen).toEqual(["target", "renamed", "renamed again"]);
      expect(ctx.index.getNode("n.target")?.text).toBe("renamed again, marked");
    });
  },
);
