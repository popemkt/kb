/**
 * `node.add`'s `matching` (DESIGN.md → Query layer → What a match requires),
 * over every store backend: the node takes what the query's conditions
 * require, goes under the parent a `child-of` names, and the query answers
 * it; what cannot be written is counted, never guessed.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import type { ActionReceipt, KbContext } from "@kb/contracts";
import { SYSTEM_IDS } from "@kb/model";
import { lowerIr, printEdn, type Condition } from "@kb/query";
import { invoke } from "../src/invoke.ts";
import { resetRegistryCache } from "../src/registry.ts";
import { bunFileSystemLayer } from "../src/platform.ts";
import { openKb } from "../src/session.ts";
import { STORE_BACKENDS, createStore, type StoreBackend } from "../src/store-selection.ts";

let roots: string[] = [];
afterEach(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true });
  roots = [];
  resetRegistryCache();
});

async function freshKb(backend: StoreBackend): Promise<KbContext> {
  const root = await mkdtemp(join(tmpdir(), "kb-matching-"));
  roots.push(root);
  await Effect.runPromise(createStore(root, backend).pipe(Effect.provide(bunFileSystemLayer)));
  const ctx = await openKb(root);
  // With days off, a node with no place goes to the top level.
  output(await invoke(ctx, { id: "extension.switch", input: { name: "days", on: false } }));
  return ctx;
}

function output(receipt: ActionReceipt): Record<string, unknown> {
  if (receipt.status !== "succeeded") {
    throw new Error(`${receipt.status}: ${JSON.stringify(receipt)}`);
  }
  return receipt.output as Record<string, unknown>;
}

async function call(ctx: KbContext, id: string, input: unknown): Promise<Record<string, unknown>> {
  return output(await invoke(ctx, { id, input }));
}

const idOf = (out: Record<string, unknown>) => String(out.id);

/** What a refused add says, and that it wrote nothing. */
async function refusal(ctx: KbContext, input: Record<string, unknown>): Promise<string> {
  const before = ctx.nodes.length;
  const receipt = await invoke(ctx, { id: "node.add", input });
  if (receipt.status !== "failed") throw new Error(`added: ${JSON.stringify(receipt)}`);
  expect(ctx.nodes.length).toBe(before);
  return receipt.message;
}

/** A tag, a status field whose options are Open and Doing, and an inbox. */
async function schema(ctx: KbContext) {
  const tag = idOf(await call(ctx, "tag.define", { name: "task" }));
  const status = idOf(await call(ctx, "field.define", { name: "status" }));
  await call(ctx, "node.update", {
    id: status,
    setProps: [{ field: SYSTEM_IDS.fieldTypeField, value: { t: "ref", v: SYSTEM_IDS.ftRef } }],
  });
  const open = idOf(await call(ctx, "node.add", { text: "Open", parent: status }));
  const doing = idOf(await call(ctx, "node.add", { text: "Doing", parent: status }));
  const inbox = idOf(await call(ctx, "node.add", { text: "Inbox", parent: null }));
  return { tag, status, open, doing, inbox };
}

async function queryNode(ctx: KbContext, edn: string): Promise<string> {
  const out = await call(ctx, "node.add", {
    text: "a search",
    parent: null,
    props: [{ field: SYSTEM_IDS.queryField, value: { t: "str", v: edn } }],
  });
  return idOf(out);
}

const ref = (v: string) => ({ t: "ref" as const, v });

const ednOf = (conditions: readonly Condition[]) => printEdn(lowerIr(conditions));

function matchingContract(backend: StoreBackend) {
  describe(`node.add matching a query (${backend})`, () => {
    test("the node takes the query's tag, value and parent, and the query answers it", async () => {
      const ctx = await freshKb(backend);
      const s = await schema(ctx);
      const edn = ednOf([
        { kind: "has-tag", tag: s.tag },
        { kind: "field-is", field: s.status, values: [{ t: "ref", v: s.doing }] },
        { kind: "child-of", node: s.inbox },
      ]);
      const query = await queryNode(ctx, edn);
      const added = await call(ctx, "node.add", { text: "write the spec", matching: query });
      const id = idOf(added);
      const node = ctx.nodes.find((n) => n.id === id);
      expect(node?.props[SYSTEM_IDS.typeField]).toEqual([{ t: "ref", v: s.tag }]);
      expect(node?.props[s.status]).toEqual([{ t: "ref", v: s.doing }]);
      expect(ctx.nodes.find((n) => n.id === s.inbox)?.children).toContain(id);
      const answer = await call(ctx, "graph.query", { query: edn });
      expect(JSON.stringify(answer)).toContain(id);
    });

    test("a query written by hand asks the same, whatever order its clauses are in", async () => {
      const ctx = await freshKb(backend);
      const s = await schema(ctx);
      const edn = `[:find ?id ?text :where [?n :f/${s.status} ?s] [?n :node/text ?text] [?t :node/id "${s.tag}"] [?s :node/id "${s.doing}"] [?n :node/id ?id] [?n :f/${SYSTEM_IDS.typeField} ?t]]`;
      const query = await queryNode(ctx, edn);
      const id = idOf(await call(ctx, "node.add", { text: "x", matching: query }));
      expect(ctx.nodes.find((n) => n.id === id)?.props).toEqual({
        [SYSTEM_IDS.typeField]: [{ t: "ref", v: s.tag }],
        [s.status]: [{ t: "ref", v: s.doing }],
      });
      const answer = await call(ctx, "graph.query", { query: edn });
      expect(JSON.stringify(answer)).toContain(id);
    });

    test("what the node holds as it is made needs no writing: its own text and values, a negation", async () => {
      const ctx = await freshKb(backend);
      const s = await schema(ctx);
      const query = await queryNode(
        ctx,
        ednOf([
          { kind: "text-contains", text: "spec", exactCase: false },
          { kind: "field-is", field: s.status, values: [s.open, s.doing].map(ref) },
          { kind: "lacks-tag", tag: s.tag },
          { kind: "instant-within", attr: "created", days: 1 },
        ]),
      );
      const added = await call(ctx, "node.add", {
        text: "write the spec",
        props: [{ field: s.status, value: ref(s.open) }],
        matching: query,
      });
      expect(added.id).toBeString();
    });

    test("a node its query would not answer is refused, and the words name what it does not hold", async () => {
      const ctx = await freshKb(backend);
      const s = await schema(ctx);
      const choice = await queryNode(
        ctx,
        ednOf([
          { kind: "has-tag", tag: s.tag },
          { kind: "field-is", field: s.status, values: [s.open, s.doing].map(ref) },
        ]),
      );
      const said = await refusal(ctx, { text: "x", matching: choice });
      expect(said).toStartWith("nothing was added");
      expect(said).toContain(`:f/${s.status}`);
      expect(said).not.toContain(`"${s.tag}"`);
      // A place the input names is the person's, and may not be the query's.
      const inbox = await queryNode(ctx, ednOf([{ kind: "child-of", node: s.inbox }]));
      expect(await refusal(ctx, { text: "x", matching: inbox, parent: null })).toContain(s.inbox);
    });

    test("a query whose conditions cannot be read is refused", async () => {
      const ctx = await freshKb(backend);
      const query = await queryNode(
        ctx,
        "[:find ?id :where [?n :node/id ?id] [?n :f/a ?x] [?n :f/b ?x]]",
      );
      expect(await refusal(ctx, { text: "x", matching: query })).toContain("cannot be told");
    });

    test("matching a node that is no query is refused", async () => {
      const ctx = await freshKb(backend);
      const plain = idOf(await call(ctx, "node.add", { text: "plain", parent: null }));
      const receipt = await invoke(ctx, {
        id: "node.add",
        input: { text: "x", matching: plain },
      });
      expect(receipt.status).toBe("failed");
    });
  });
}

for (const backend of STORE_BACKENDS) matchingContract(backend);
