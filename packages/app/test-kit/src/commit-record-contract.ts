/** Commit receipts and their durable attribution, shared by every store contract. */
import { expect } from "bun:test";
import { Effect } from "effect";
import { onWire, type ActionRequest, type KbContext } from "@kb/contracts";
import { present } from "@kb/model";
import { invokeReceiptEffect, IN_PROCESS_WIRE, kbRuntimeLayer } from "@kb/runtime";
import {
  CONTRACT_AT as AT,
  backendRoot,
  openSession,
  plainNode,
  scratchRoot,
  type StoreFactory,
} from "./store-session.ts";

export function commitReceiptNamesItsWrite(makeStore: StoreFactory): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* scratchRoot;
        const one = makeStore(root);
        const two = makeStore(root);
        yield* one.commitEffect(
          { upserts: [plainNode("a", "first"), plainNode("drop", "remove me")], deletes: [] },
          { at: AT },
        );
        // One has kept an older state; its receipt must name what two left,
        // not what one remembers from its earlier commit.
        yield* two.commitEffect(
          { upserts: [plainNode("a", "other writer")], deletes: [] },
          { at: AT },
        );
        const landed = yield* one.commitEffect(
          { upserts: [plainNode("a", "ours"), plainNode("new", "created")], deletes: ["drop"] },
          { at: AT, actor: "cli" },
        );
        const committed = present(landed.record, "expected a nonempty commit record");
        expect(committed.ops).toEqual(landed.tx);
        expect(committed.actor).toBe("cli");
        expect(landed.writes.map(({ before, after }) => [before?.text, after?.text])).toEqual([
          ["other writer", "ours"],
          [undefined, "created"],
          ["remove me", undefined],
        ]);
        yield* two.commitEffect(
          { upserts: [plainNode("later", "later")], deletes: [] },
          { at: AT },
        );
        expect(one.txTail.entries().find(({ rev }) => rev === committed.rev)).toEqual(committed);
        expect(committed.rev).toBeLessThan(one.txTail.head());
        const empty = yield* one.commitEffect({ upserts: [], deletes: [] }, { at: AT });
        expect(empty.record).toBeNull();
        expect(empty.writes).toEqual([]);
      }),
    ),
  );
}

/**
 * Who made a commit, the person it was made for, the tab session it was
 * made in and the caller's `via` label are recorded on its tail entry, durably and only when said: a record
 * naming them reads back with them from another store over the same files,
 * one naming none reads back with no key, and a call made through the invoke
 * core records all three without its caller saying more.
 */
export function tailRecordsWhoCommitted(makeStore: StoreFactory): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* backendRoot(makeStore);
        const store = makeStore(root);
        // A person is recorded by id and name; a provider's claims never reach the log.
        const ana = {
          id: "tailscale:ana@example.com",
          name: "Ana",
          provider: "tailscale",
          claims: { "example.com/cap/kitty": [{ pay: true }] },
        };
        yield* store.commitEffect(
          { upserts: [plainNode("n-agent", "a")], deletes: [] },
          { at: AT, actor: "agent", person: ana, session: "tab.a", via: "job:a" },
        );
        yield* store.commitEffect({ upserts: [plainNode("n-none", "b")], deletes: [] }, { at: AT });
        const reaction = { kind: "reaction", id: "ext.router.route" } as const;
        yield* store.commitEffect(
          { upserts: [plainNode("n-reaction", "reacted")], deletes: [] },
          { at: AT, actor: reaction },
        );
        const [agent, none, reacted] = makeStore(root).txTail.entries().slice(-3);
        expect(reacted?.actor).toEqual(reaction);
        expect(agent?.actor).toBe("agent");
        expect(agent?.person).toEqual({ id: ana.id, name: ana.name });
        expect(agent?.session).toBe("tab.a");
        expect(agent?.via).toBe("job:a");
        expect(
          none !== undefined &&
            ("actor" in none || "person" in none || "session" in none || "via" in none),
        ).toBe(false);

        const ctx = yield* openSession(root);
        const made = yield* invokeReceiptEffect(
          ctx,
          onWire(
            IN_PROCESS_WIRE,
            { id: "node.add", input: { id: "n-cli", text: "c" }, session: "tab.b", via: "job:b" },
            ana,
          ),
        ).pipe(Effect.provide(kbRuntimeLayer(ctx)));
        expect(made.status).toBe("succeeded");
        expect(makeStore(root).txTail.entries().at(-1)).toMatchObject({
          actor: "cli",
          person: { id: ana.id, name: ana.name },
          session: "tab.b",
          via: "job:b",
        });
      }),
    ),
  );
}

/** Make `request` in `ctx`'s session, as a call that reached it in this process. */
function send(ctx: KbContext, request: ActionRequest) {
  return invokeReceiptEffect(ctx, onWire(IN_PROCESS_WIRE, request)).pipe(
    Effect.provide(kbRuntimeLayer(ctx)),
  );
}

/**
 * A call sent again under its own id commits once. The second is answered
 * as succeeded and changes nothing, whether it comes later, from a session
 * that never saw the first (a server started since), or while the first
 * still runs. A call under another id, or under none, runs as it is.
 */
export function aRepeatedCallCommitsOnce(makeStore: StoreFactory): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* backendRoot(makeStore);
        const tail = () => makeStore(root).txTail;
        const textsUnder = Effect.fnUntraced(function* (parent: string) {
          const nodes = yield* makeStore(root).loadEffect;
          const children = nodes.find(({ id }) => id === parent)?.children ?? [];
          return children.map((id) => nodes.find((node) => node.id === id)?.text);
        });

        const first = yield* openSession(root);
        yield* send(first, { id: "node.add", input: { id: "n-home", text: "home", parent: null } });
        // No id of its own in the input: run twice, it would add a second node.
        const add = {
          id: "node.add",
          input: { text: "once", parent: "n-home" },
          callId: "call-add",
        };
        const made = yield* send(first, add);
        expect(made).toMatchObject({ status: "succeeded", output: { node: { text: "once" } } });
        const head = tail().head();

        expect(yield* send(first, add)).toEqual({
          status: "succeeded",
          id: "node.add",
          output: null,
        });
        const later = yield* openSession(root);
        expect(yield* send(later, add)).toMatchObject({ status: "succeeded", output: null });
        expect(tail().head()).toBe(head);
        expect(yield* textsUnder("n-home")).toEqual(["once"]);

        const crossed = { ...add, input: { ...add.input, text: "crossed" }, callId: "call-cross" };
        const both = yield* Effect.all([send(first, crossed), send(later, crossed)], {
          concurrency: "unbounded",
        });
        expect(both.map(({ status }) => status)).toEqual(["succeeded", "succeeded"]);
        expect(tail().head()).toBe(head + 1);
        expect(yield* textsUnder("n-home")).toEqual(["once", "crossed"]);

        // A call that failed committed nothing, so sent again it is judged again.
        const orphan = {
          id: "node.add",
          input: { text: "late", parent: "n-late" },
          callId: "call-late",
        };
        expect((yield* send(first, orphan)).status).toBe("failed");
        yield* send(first, { id: "node.add", input: { id: "n-late", text: "late", parent: null } });
        expect((yield* send(first, orphan)).status).toBe("succeeded");
        expect(yield* textsUnder("n-late")).toEqual(["late"]);

        yield* send(first, { ...add, callId: "call-other" });
        expect(yield* textsUnder("n-home")).toEqual(["once", "crossed", "once"]);
      }),
    ),
  );
}
