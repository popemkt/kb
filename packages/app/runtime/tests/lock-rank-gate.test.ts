/**
 * Part 2 tests: the commit gate sees the finalized transaction (including
 * seed choices and store-generated rank repairs) across JSONL and SQLite:
 * - a rank repair that moves a locked node against its siblings (e.g., an
 *   unlocked root tying a locked root's rank so `rankTx` pushes the locked
 *   root behind it) is refused and writes nothing;
 * - a rank repair that rewrites ranks while keeping the exact same visible
 *   sibling order (e.g., repairing a locked child's overlong/tied rank when
 *   an unlocked sibling is appended) is allowed.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { KbStore, onWire } from "@kb/contracts";
import {
  SYSTEM_IDS,
  canonicalJson,
  canonicalJsonl,
  compareRootOrder,
  extensionNodeId,
  lockNodeId,
  present,
  type KbNode,
} from "@kb/model";
import { jsonlStorePath } from "@kb/store-jsonl";
import { sqliteStorePath } from "@kb/store-sqlite";
import { persistEffect } from "@kb/operations";
import { CONTRACT_AT } from "@kb/test-kit";
import { IN_PROCESS_WIRE, invokeReceiptEffect, kbRuntimeLayer } from "../src/index.ts";
import { openKbEffect } from "../src/open.ts";
import { bunFileSystemLayer } from "../src/platform.ts";
import { resetRegistryCache } from "../src/registry.ts";
import { STORE_BACKENDS, createStore, type StoreBackend } from "../src/store-selection.ts";

const LOCK_ID = lockNodeId("kitty", "ranktest");

const dirs: string[] = [];

afterEach(async () => {
  resetRegistryCache();
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function openBackend(backend: StoreBackend) {
  const root = await mkdtemp(join(tmpdir(), `kb-lock-rank-${backend}-`));
  dirs.push(root);
  await Effect.runPromise(createStore(root, backend).pipe(Effect.provide(bunFileSystemLayer)));
  return Effect.runPromise(openKbEffect(root).pipe(Effect.provide(bunFileSystemLayer)));
}

/**
 * Open a seeded store, replace its node set with the seed plus `extraNodes`
 * written straight to the files, so ranks the fixture leaves missing or tied
 * reach the session un-repaired (a normal commit runs `rankTx`).
 */
async function openRawBackend(backend: StoreBackend, extraNodes: readonly KbNode[]) {
  const root = await mkdtemp(join(tmpdir(), `kb-lock-rank-raw-${backend}-`));
  dirs.push(root);
  await Effect.runPromise(createStore(root, backend).pipe(Effect.provide(bunFileSystemLayer)));
  const seed = await Effect.runPromise(openKbEffect(root).pipe(Effect.provide(bunFileSystemLayer)));
  await Effect.runPromise(seed.store.closeEffect);
  const extraIds = new Set(extraNodes.map((node) => node.id));
  if (backend === "jsonl") {
    const path = jsonlStorePath(root);
    const current = (await readFile(path, "utf8"))
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as KbNode)
      .filter((node) => !extraIds.has(node.id));
    await writeFile(path, canonicalJsonl([...current, ...extraNodes]));
  } else {
    const db = new Database(sqliteStorePath(root));
    const insert = db.prepare(
      "INSERT INTO nodes (id, body) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET body = excluded.body",
    );
    for (const node of extraNodes) insert.run(node.id, canonicalJson(node));
    db.close();
  }
  return Effect.runPromise(openKbEffect(root).pipe(Effect.provide(bunFileSystemLayer)));
}

function makeNode(
  id: string,
  text: string,
  props: KbNode["props"] = {},
  children: string[] = [],
  order?: string,
): KbNode {
  return {
    id,
    text,
    props,
    children,
    ...(order === undefined ? {} : { order }),
    createdAt: CONTRACT_AT,
    updatedAt: CONTRACT_AT,
  };
}

function lockFixture(extra: readonly KbNode[]): KbNode[] {
  return [
    makeNode(extensionNodeId("kitty"), "Kitty"),
    makeNode(LOCK_ID, "Kitty rank lock", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.lockTag }],
      [SYSTEM_IDS.lockHolderField]: [{ t: "ref", v: extensionNodeId("kitty") }],
      [SYSTEM_IDS.lockKeepsField]: [{ t: "ref", v: SYSTEM_IDS.lockKeepsNode }],
    }),
    ...extra,
  ];
}

for (const backend of STORE_BACKENDS) {
  describe(`finalized gate & rank repair (${backend})`, () => {
    test("a non-holder cannot move a locked root behind a sibling via rank-repair tie breaking", async () => {
      const ctx = await openBackend(backend);
      // Visible root order: z.locked ("a") comes BEFORE a.unlocked ("z").
      const lockedRoot: KbNode = {
        id: "z.locked",
        text: "Locked root",
        props: { [SYSTEM_IDS.locksField]: [{ t: "ref", v: LOCK_ID }] },
        children: [],
        order: "a",
        createdAt: CONTRACT_AT,
        updatedAt: CONTRACT_AT,
      };
      const unlockedRoot: KbNode = {
        id: "a.unlocked",
        text: "Unlocked root",
        props: {},
        children: [],
        order: "z",
        createdAt: CONTRACT_AT,
        updatedAt: CONTRACT_AT,
      };
      await Effect.runPromise(
        ctx.store.commitEffect(
          { upserts: lockFixture([lockedRoot, unlockedRoot]), deletes: [] },
          { at: CONTRACT_AT },
        ),
      );
      // Non-holder updates ONLY a.unlocked to order "a" (tying z.locked). Because
      // "a.unlocked" < "z.locked", rankTx would rewrite z.locked.order to "b" and
      // move z.locked AFTER a.unlocked without z.locked ever appearing in tx.
      const result = await Effect.runPromise(
        persistEffect(ctx, {
          upserts: [{ ...unlockedRoot, order: "a", updatedAt: CONTRACT_AT }],
          deletes: [],
        }).pipe(
          Effect.provideService(KbStore, ctx.store),
          Effect.match({
            onFailure: (err) => ({ ok: false as const, code: err.code, details: err.details }),
            onSuccess: () => ({ ok: true as const }),
          }),
        ),
      );

      expect(result).toMatchObject({
        ok: false,
        code: "forbidden",
        details: expect.objectContaining({ rule: "kept", id: "z.locked", part: "place" }),
      });

      const stored = await Effect.runPromise(ctx.store.loadEffect);
      const visible = stored
        .filter((n) => n.id === "z.locked" || n.id === "a.unlocked")
        .toSorted(compareRootOrder)
        .map((n) => n.id);
      expect(visible).toEqual(["z.locked", "a.unlocked"]);
      expect(
        present(
          stored.find((n) => n.id === "z.locked"),
          "locked root",
        ).order,
      ).toBe("a");
    });

    test("an order-preserving rank repair on a locked child is allowed when an unlocked sibling is appended", async () => {
      const ctx = await openBackend(backend);
      // Locked children have an overlong rank (> 12 chars) so rankTx will respread
      // the sibling group when a new unlocked child is appended, keeping [l1, l2, u].
      const locked1: KbNode = {
        id: "n.locked.1",
        text: "Locked 1",
        props: { [SYSTEM_IDS.locksField]: [{ t: "ref", v: LOCK_ID }] },
        children: [],
        order: "aaaaaaaaaaaaa",
        createdAt: CONTRACT_AT,
        updatedAt: CONTRACT_AT,
      };
      const locked2: KbNode = {
        id: "n.locked.2",
        text: "Locked 2",
        props: { [SYSTEM_IDS.locksField]: [{ t: "ref", v: LOCK_ID }] },
        children: [],
        order: "m",
        createdAt: CONTRACT_AT,
        updatedAt: CONTRACT_AT,
      };
      const parent: KbNode = {
        id: "n.parent",
        text: "Parent",
        props: {},
        children: [locked1.id, locked2.id],
        createdAt: CONTRACT_AT,
        updatedAt: CONTRACT_AT,
      };
      await Effect.runPromise(
        ctx.store.commitEffect(
          { upserts: lockFixture([locked1, locked2, parent]), deletes: [] },
          { at: CONTRACT_AT },
        ),
      );

      const newSibling: KbNode = {
        id: "n.unlocked.3",
        text: "Unlocked 3",
        props: {},
        children: [],
        createdAt: CONTRACT_AT,
        updatedAt: CONTRACT_AT,
      };
      const result = await Effect.runPromise(
        persistEffect(ctx, {
          upserts: [
            newSibling,
            {
              ...parent,
              children: [locked1.id, locked2.id, newSibling.id],
              updatedAt: CONTRACT_AT,
            },
          ],
          deletes: [],
        }).pipe(
          Effect.provideService(KbStore, ctx.store),
          Effect.match({
            onFailure: (err) => ({ ok: false as const, code: err.code, message: err.message }),
            onSuccess: () => ({ ok: true as const }),
          }),
        ),
      );

      expect(result).toEqual({ ok: true });
      const stored = await Effect.runPromise(ctx.store.loadEffect);
      const savedParent = present(
        stored.find((n) => n.id === parent.id),
        "parent",
      );
      expect(savedParent.children).toEqual([locked1.id, locked2.id, newSibling.id]);
      const l1 = present(
        stored.find((n) => n.id === locked1.id),
        "l1",
      );
      const l2 = present(
        stored.find((n) => n.id === locked2.id),
        "l2",
      );
      expect(l1.order).toBeDefined();
      expect(l2.order).toBeDefined();
      expect((l1.order ?? "") < (l2.order ?? "")).toBe(true);
    });

    test("moving an unlocked row past one locked row is allowed at root and under a parent, while writing the locked node's place or protecting parent children is refused", async () => {
      const ctx = await openBackend(backend);
      const childrenLockId = lockNodeId("kitty", "parentchildren");
      const childrenLock = makeNode(childrenLockId, "Kitty children lock", {
        [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.lockTag }],
        [SYSTEM_IDS.lockHolderField]: [{ t: "ref", v: extensionNodeId("kitty") }],
        [SYSTEM_IDS.lockKeepsField]: [{ t: "ref", v: SYSTEM_IDS.lockKeepsChildren }],
      });
      const lockedRoot = makeNode(
        "r.locked",
        "Locked root",
        { [SYSTEM_IDS.locksField]: [{ t: "ref", v: LOCK_ID }] },
        [],
        "b",
      );
      const unlockedRoot = makeNode("r.unlocked", "Unlocked root", {}, [], "c");
      const lockedChild = makeNode(
        "c.locked",
        "Locked child",
        { [SYSTEM_IDS.locksField]: [{ t: "ref", v: LOCK_ID }] },
        [],
        "b",
      );
      const unlockedChild = makeNode("c.unlocked", "Unlocked child", {}, [], "c");
      const openParent = makeNode("p.open", "Open parent", {}, [lockedChild.id, unlockedChild.id]);
      const lockedChild2 = makeNode(
        "c.locked2",
        "Locked child 2",
        { [SYSTEM_IDS.locksField]: [{ t: "ref", v: LOCK_ID }] },
        [],
        "b",
      );
      const unlockedChild2 = makeNode("c.unlocked2", "Unlocked child 2", {}, [], "c");
      const lockedParent = makeNode(
        "p.locked",
        "Children-locked parent",
        { [SYSTEM_IDS.locksField]: [{ t: "ref", v: childrenLockId }] },
        [lockedChild2.id, unlockedChild2.id],
      );
      await Effect.runPromise(
        ctx.store.commitEffect(
          {
            upserts: lockFixture([
              childrenLock,
              lockedRoot,
              unlockedRoot,
              lockedChild,
              unlockedChild,
              openParent,
              lockedChild2,
              unlockedChild2,
              lockedParent,
            ]),
            deletes: [],
          },
          { at: CONTRACT_AT },
        ),
      );

      const attempt = (upserts: KbNode[]) =>
        Effect.runPromise(
          persistEffect(ctx, { upserts, deletes: [] }).pipe(
            Effect.provideService(KbStore, ctx.store),
            Effect.match({
              onFailure: (err) => ({ ok: false as const, code: err.code, details: err.details }),
              onSuccess: () => ({ ok: true as const }),
            }),
          ),
        );

      // 1. At root: moving an unlocked sibling past a locked root is allowed.
      expect(await attempt([{ ...unlockedRoot, order: "a" }])).toEqual({ ok: true });
      // Writing the locked root's own place is refused.
      expect(await attempt([{ ...lockedRoot, order: "z" }])).toMatchObject({
        ok: false,
        code: "forbidden",
        details: expect.objectContaining({ rule: "kept", id: lockedRoot.id, part: "place" }),
      });

      // 2. Under an unlocked parent: moving an unlocked child past a locked child is allowed.
      expect(
        await attempt([
          { ...openParent, children: [unlockedChild.id, lockedChild.id] },
          { ...unlockedChild, order: "a" },
        ]),
      ).toEqual({ ok: true });

      // 3. Under a children-locked parent: moving an unlocked child past a locked child is refused.
      expect(
        await attempt([
          { ...lockedParent, children: [unlockedChild2.id, lockedChild2.id] },
          { ...unlockedChild2, order: "a" },
        ]),
      ).toMatchObject({
        ok: false,
        code: "forbidden",
        details: expect.objectContaining({ rule: "kept", id: lockedParent.id, part: "children" }),
      });
    });

    test("a non-holder cannot move a locked child via node.update under an unlocked parent, while moving an unlocked sibling past a locked child still works", async () => {
      const ctx = await openBackend(backend);
      const lockedChild = makeNode(
        "c.l",
        "Locked child",
        { [SYSTEM_IDS.locksField]: [{ t: "ref", v: LOCK_ID }] },
        [],
        "b",
      );
      const unlockedChild = makeNode("c.u", "Unlocked child", {}, [], "c");
      const openParent = makeNode("p.u", "Open parent", {}, [lockedChild.id, unlockedChild.id]);

      await Effect.runPromise(
        ctx.store.commitEffect(
          { upserts: lockFixture([lockedChild, unlockedChild, openParent]), deletes: [] },
          { at: CONTRACT_AT },
        ),
      );

      const update = (input: Record<string, unknown>) =>
        Effect.runPromise(
          invokeReceiptEffect(
            ctx,
            onWire(IN_PROCESS_WIRE, { id: "node.update", input, actor: "cli" }),
          ).pipe(Effect.provide(kbRuntimeLayer(ctx))),
        );

      // Moving the locked child itself via node.update MUST be refused.
      const movedLocked = await update({ id: lockedChild.id, parent: openParent.id, position: 1 });
      expect(movedLocked).toMatchObject({
        status: "failed",
        code: "forbidden",
        details: expect.objectContaining({ rule: "kept", id: lockedChild.id, part: "place" }),
      });
      expect(ctx.index.getNode(openParent.id)?.children).toEqual([
        lockedChild.id,
        unlockedChild.id,
      ]);
      expect(ctx.index.getNode(lockedChild.id)?.order).toBe("b");

      // Moving an unlocked child past the locked child still works.
      const movedUnlocked = await update({
        id: unlockedChild.id,
        parent: openParent.id,
        position: 0,
      });
      expect(movedUnlocked.status).toBe("succeeded");
      expect(ctx.index.getNode(openParent.id)?.children).toEqual([
        unlockedChild.id,
        lockedChild.id,
      ]);
    });

    test("moving an unlocked sibling past a locked one works while missing or tied ranks are repaired in the same write", async () => {
      const lockId = LOCK_ID;
      const locked = (id: string, order?: string) =>
        makeNode(id, id, { [SYSTEM_IDS.locksField]: [{ t: "ref", v: lockId }] }, [], order);
      const unlocked = (id: string, order?: string) => makeNode(id, id, {}, [], order);
      const nodes: KbNode[] = [
        ...lockFixture([]),
        // Top-level missing ranks: l before u by compareRootOrder (id order).
        locked("a.unranked.l"),
        unlocked("b.unranked.u"),
        // Top-level tied ranks: x and l share "a"; u moves before both and the tie repair rewrites l.
        unlocked("a.tied.x", "a"),
        locked("b.tied.l", "a"),
        unlocked("c.tied.u", "c"),
        // Children missing ranks.
        locked("c.ul"),
        unlocked("c.uu"),
        makeNode("p.unranked", "p.unranked", {}, ["c.ul", "c.uu"]),
        // Children tied ranks: x and l share "a"; z moves before both and the tie repair rewrites l.
        unlocked("c.tx", "a"),
        locked("c.tl", "a"),
        unlocked("c.tz", "c"),
        makeNode("p.tied", "p.tied", {}, ["c.tx", "c.tl", "c.tz"]),
      ];
      const ctx = await openRawBackend(backend, nodes);
      const order = (id: string) => ctx.index.getNode(id)?.order;
      // The raw set really carries missing and tied ranks, not already-repaired ones.
      expect(order("c.ul")).toBeUndefined();
      expect(order("c.uu")).toBeUndefined();
      expect(order("a.unranked.l")).toBeUndefined();
      expect(order("b.unranked.u")).toBeUndefined();
      expect([order("c.tx"), order("c.tl")]).toEqual(["a", "a"]);
      expect([order("a.tied.x"), order("b.tied.l")]).toEqual(["a", "a"]);

      const update = (input: Record<string, unknown>) =>
        Effect.runPromise(
          invokeReceiptEffect(
            ctx,
            onWire(IN_PROCESS_WIRE, { id: "node.update", input, actor: "cli" }),
          ).pipe(Effect.provide(kbRuntimeLayer(ctx))),
        );

      // Unranked child: moving u before l makes the store rank l in the same write.
      const movedUnrankedChild = await update({
        id: "c.uu",
        parent: "p.unranked",
        position: 0,
      });
      expect(movedUnrankedChild.status).toBe("succeeded");
      expect(ctx.index.getNode("p.unranked")?.children).toEqual(["c.uu", "c.ul"]);
      expect(order("c.ul")).toBeDefined();

      // Unranked root: same, at the top level.
      const movedUnrankedRoot = await update({
        id: "b.unranked.u",
        parent: null,
        position: 0,
      });
      expect(movedUnrankedRoot.status).toBe("succeeded");
      expect(
        ["a.unranked.l", "b.unranked.u"]
          .map((id) => present(ctx.index.getNode(id), id))
          .toSorted(compareRootOrder)
          .map((n) => n.id),
      ).toEqual(["b.unranked.u", "a.unranked.l"]);
      expect(order("a.unranked.l")).toBeDefined();

      // Tied child: moving z before the tied pair repairs l's rank, still allowed.
      const movedTiedChild = await update({ id: "c.tz", parent: "p.tied", position: 0 });
      expect(movedTiedChild.status).toBe("succeeded");
      expect(ctx.index.getNode("p.tied")?.children).toEqual(["c.tz", "c.tx", "c.tl"]);
      expect(order("c.tl")).not.toBe("a");

      // Tied root: moving u before the tied pair repairs l's rank, still allowed.
      const movedTiedRoot = await update({ id: "c.tied.u", parent: null, position: 0 });
      expect(movedTiedRoot.status).toBe("succeeded");
      expect(
        ["a.tied.x", "b.tied.l", "c.tied.u"]
          .map((id) => present(ctx.index.getNode(id), id))
          .toSorted(compareRootOrder)
          .map((n) => n.id),
      ).toEqual(["c.tied.u", "a.tied.x", "b.tied.l"]);
      expect(order("b.tied.l")).not.toBe("a");
    });
  });
}
