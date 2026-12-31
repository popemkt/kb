import { describe, expect, it } from "vitest";
import { Effect } from "effect";
import { domainError, type KbNode } from "@kb/model";
import { BrowserStore } from "./browser-store";

const AT = "2026-09-06T00:00:00.000Z";

const node = (id: string, text: string): KbNode => ({
  id,
  text,
  props: {},
  children: [],
  createdAt: "2026-09-06T00:00:00.000Z",
  updatedAt: "2026-09-06T00:00:00.000Z",
});

describe("BrowserStore", () => {
  it("commits into memory and advances its generation fingerprint", async () => {
    const store = new BrowserStore([node("a", "before")]);
    const initial = Number(await Effect.runPromise(store.fingerprint));
    await Effect.runPromise(
      store.commitEffect(
        { upserts: [node("a", "after"), node("b", "new")], deletes: [] },
        {
          at: AT,
        },
      ),
    );
    const afterFirstCommit = Number(await Effect.runPromise(store.fingerprint));
    await Effect.runPromise(store.commitEffect({ upserts: [], deletes: ["b"] }, { at: AT }));

    // The commit settles ranks like every store's does (DESIGN.md → Sibling ranks).
    const [held, ...rest] = await Effect.runPromise(store.loadEffect);
    expect(rest).toEqual([]);
    expect(held).toEqual({ ...node("a", "after"), order: held?.order });
    expect(held?.order).toMatch(/^[0-9a-z]+$/);
    expect(afterFirstCommit).toBe(initial + 1);
    expect(Number(await Effect.runPromise(store.fingerprint))).toBe(afterFirstCommit + 1);
    expect(store.path).toBe("browser");
    // Both commits are recorded, so the replica's own writes go through the
    // same sequence a server tx arrives on.
    expect(store.txTail.entries().map((tx) => tx.rev)).toEqual([1, 2]);
  });

  it("takes a conditional commit only on the generation it names", async () => {
    const store = new BrowserStore([node("a", "a")]);
    const seen = await Effect.runPromise(store.fingerprint);
    await Effect.runPromise(
      store.commitEffect({ upserts: [node("b", "b")], deletes: [] }, { at: AT }, seen),
    );

    const stale = await Effect.runPromise(
      Effect.flip(store.commitEffect({ upserts: [node("c", "c")], deletes: [] }, { at: AT }, seen)),
    );
    expect(stale.code).toBe("conflict");
    expect((await Effect.runPromise(store.loadEffect)).map((n) => n.id)).toEqual(["a", "b"]);
    expect(store.txTail.entries()).toHaveLength(1);
  });

  it("validates the post-rankTx delta before committing and writes nothing on refusal", async () => {
    const locked = { ...node("z.locked", "locked"), order: "a" };
    const unlocked = { ...node("a.unlocked", "unlocked"), order: "z" };
    const store = new BrowserStore([locked, unlocked]);
    const beforeFingerprint = await Effect.runPromise(store.fingerprint);
    let repairedOrder: string | undefined;

    const refused = await Effect.runPromise(
      Effect.flip(
        store.commitEffect(
          { upserts: [{ ...unlocked, order: "a" }], deletes: [] },
          { at: AT },
          undefined,
          (applied, base) => {
            const repaired = applied.upserts.find((n) => n.id === locked.id);
            repairedOrder = repaired?.order;
            if (repaired !== undefined && repaired.order !== base.get(locked.id)?.order) {
              return domainError("forbidden", "locked sibling moved");
            }
            return null;
          },
        ),
      ),
    );
    expect(refused.code).toBe("forbidden");
    expect(repairedOrder).toBeDefined();
    expect(repairedOrder).not.toBe("a");
    expect(await Effect.runPromise(store.fingerprint)).toBe(beforeFingerprint);
    expect(store.txTail.entries()).toHaveLength(0);
    expect((await Effect.runPromise(store.loadEffect)).find((n) => n.id === locked.id)?.order).toBe(
      "a",
    );
  });
});
