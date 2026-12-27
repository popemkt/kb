/**
 * A write costs what it reaches, not the store it lands in (DESIGN.md →
 * Storage, "A write is checked against what it reaches"): once a session
 * and its store have answered one write of a kind, the next one, planned,
 * guarded by every family, checked, ranked and committed, reads a bounded
 * number of nodes in a store of thousands. Counted on `StoreState`, the one
 * holder of a store's nodes: each node read by id is one, and a walk of the
 * whole set is all of them. Held over SQLite, since a JSONL commit writes
 * its whole file.
 */
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import type { KbContext } from "@kb/contracts";
import { present, StoreState, SYSTEM_IDS, type KbNode, type NodeId } from "@kb/model";
import { persist } from "@kb/test-kit";
import { invoke } from "../src/index.ts";
import { bunFileSystemLayer } from "../src/platform.ts";
import { openKb } from "../src/session.ts";
import { createStore } from "../src/store-selection.ts";

const AT = "2026-12-25T00:00:00.000Z";
const PAGES = 300;
const ROWS = 10;
/** The pages from this one on are in Trash, which a write elsewhere does not read. */
const TRASHED = 260;

function node(id: NodeId, text: string, children: NodeId[] = []): KbNode {
  return { id, text, props: {}, children, createdAt: AT, updatedAt: AT };
}

const pageId = (page: number) => `n.page-${page}`;
const rowId = (page: number, row: number) => `n.page-${page}.${row}`;

/** Pages of rows: a few hundred roots over thousands of nodes. */
function pages(): KbNode[] {
  return Array.from({ length: PAGES }, (_, page) => {
    const rows = Array.from({ length: ROWS }, (__, row) => rowId(page, row));
    return [node(pageId(page), `page ${page}`, rows), ...rows.map((id) => node(id, `row ${id}`))];
  }).flat();
}

/** Each kind of write, over a page of its own, so no write meets another's. */
const WRITES: Record<string, (page: number) => { id: string; input: unknown }> = {
  "a text edit": (page) => ({
    id: "node.update",
    input: { id: rowId(page, 0), text: "edited" },
  }),
  "a value set by its field's name": (page) => ({
    id: "node.update",
    input: {
      id: rowId(page, 0),
      setProps: [{ field: "node description", value: { t: "str", v: "said" } }],
    },
  }),
  "an add": (page) => ({ id: "node.add", input: { text: "new", parent: pageId(page) } }),
  "a reorder": (page) => ({ id: "node.update", input: { id: rowId(page, 7), position: 2 } }),
  "a move to another page": (page) => ({
    id: "node.update",
    input: { id: rowId(page, 1), parent: pageId(page + 1) },
  }),
  "a move into Trash": (page) => ({
    id: "node.update",
    input: { id: rowId(page, 2), parent: SYSTEM_IDS.trash },
  }),
  "a move out of Trash": (page) => ({
    id: "node.update",
    input: { id: rowId(TRASHED + page, 2), parent: pageId(page) },
  }),
  "a delete": (page) => ({ id: "node.delete", input: { id: rowId(page, 3) } }),
};

/** Far above what any of these reads, far below the store. */
const BOUND = 400;

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "kb-write-reach-"));
  await Effect.runPromise(createStore(root, "sqlite").pipe(Effect.provide(bunFileSystemLayer)));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function write(ctx: KbContext, call: { id: string; input: unknown }): Promise<void> {
  expect(await invoke(ctx, call)).toMatchObject({ status: "succeeded" });
}

/** How many nodes `run` read off every kept state of a store of `size` nodes. */
async function nodesReadBy(size: number, run: () => Promise<void>): Promise<number> {
  const gets = spyOn(StoreState.prototype, "get");
  const walks = spyOn(StoreState.prototype, "values");
  try {
    await run();
    return gets.mock.calls.length + walks.mock.calls.length * size;
  } finally {
    gets.mockRestore();
    walks.mockRestore();
  }
}

test("each kind of write reads a bounded number of nodes in a store of thousands", async () => {
  const ctx = await openKb(root);
  await persist(ctx, { upserts: pages(), deletes: [] });
  const trash = present(ctx.index.getNode(SYSTEM_IDS.trash), "a store holds Trash");
  const trashed = Array.from({ length: PAGES - TRASHED }, (_, at) => pageId(TRASHED + at));
  await persist(ctx, { upserts: [{ ...trash, children: trashed }], deletes: [] });
  const size = ctx.nodes.length;
  expect(size).toBeGreaterThan(PAGES * ROWS);
  let page = 0;
  const reads: Record<string, number> = {};
  for (const [kind, call] of Object.entries(WRITES)) {
    // The first of a kind may read the whole set, once, for an index it is the first to ask for.
    await write(ctx, call((page += 2)));
    reads[kind] = await nodesReadBy(size, () => write(ctx, call((page += 2))));
  }
  for (const [kind, read] of Object.entries(reads))
    expect(read, `${kind} read ${read} nodes`).toBeLessThan(BOUND);
});
