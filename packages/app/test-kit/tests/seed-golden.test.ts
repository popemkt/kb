import {
  ONTOLOGY_IDS,
  ontologiesExtension,
  OntologyListView,
  OntologyScopeView,
} from "@kb/ontologies";
import { describe, expect, test } from "bun:test";
import {
  allowedRefIdsOf,
  canonicalJsonl,
  present,
  SYSTEM_IDS,
  extensionNodeId,
  typeRefsOf,
  viewOptionId,
} from "@kb/model";
import { GraphIndex, derivedWith } from "@kb/query";
import { Effect } from "effect";
import { ACTOR_OPTION_IDS, GOVERNANCE_IDS } from "@kb/governance";
import { STORE_BACKENDS, createStore, bunFileSystemLayer } from "@kb/runtime";
import { openSession } from "../src/store-session.ts";
import { bundledSeed, bundledOwners } from "@kb/bundled";
import { CONTRACT_AT, seedGolden, scratchRoot } from "@kb/test-kit";

/*
 * The fresh seed, whole and keyed by id, is the golden byte for byte: moving a
 * family's ids to its own package moves no node, and no parent's children
 * reorder. A deliberate seed change regenerates the file in the same commit.
 */
describe("seed golden", () => {
  test("a fresh store's seed is the golden, children order included", () => {
    expect(canonicalJsonl(bundledSeed(CONTRACT_AT))).toBe(seedGolden());
  });
});

for (const backend of STORE_BACKENDS) {
  test(`${backend}: an older store gains the reaction actor once`, () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const root = yield* scratchRoot;
          yield* createStore(root, backend).pipe(Effect.provide(bunFileSystemLayer));
          const ctx = yield* openSession(root);
          const actorField = present(
            ctx.nodes.find(({ id }) => id === GOVERNANCE_IDS.actorField),
            "actor field",
          );
          yield* ctx.store.commitEffect(
            {
              upserts: [
                {
                  ...actorField,
                  children: actorField.children.filter((id) => id !== ACTOR_OPTION_IDS.reaction),
                },
              ],
              deletes: [ACTOR_OPTION_IDS.reaction],
            },
            { at: CONTRACT_AT },
          );
          const before = ctx.store.txTail.head();
          yield* openSession(root);
          expect(ctx.store.txTail.head()).toBe(before + 1);
          expect(
            ctx.store.txTail
              .entries()
              .at(-1)
              ?.ops.upserts.map(({ id }) => id)
              .toSorted(),
          ).toEqual([ACTOR_OPTION_IDS.reaction, GOVERNANCE_IDS.actorField].toSorted());
          const once = canonicalJsonl(yield* ctx.store.loadEffect);
          yield* openSession(root);
          expect(ctx.store.txTail.head()).toBe(before + 1);
          expect(canonicalJsonl(yield* ctx.store.loadEffect)).toBe(once);
        }),
      ),
    ));
}

describe("shortcut target choices", () => {
  test("offers unbound commands and ordinary action recipes alongside registered intents", () => {
    const at = "2026-11-11T00:00:00.000Z";
    const seed = bundledSeed(at);
    const make = (id: string, tag: string) => ({
      id,
      text: id,
      props: { "sys.f.type": [{ t: "ref" as const, v: tag }] },
      children: [],
      createdAt: at,
      updatedAt: at,
    });
    const graph = new Map(
      [...seed, make("unbound-command", "sys.command"), make("unbound-call", "sys.call")].map(
        (node) => [node.id, node],
      ),
    );
    const field = present(
      seed.find(({ id }) => id === "sys.f.shortcut.runs"),
      "runs field",
    );
    expect(field.props[SYSTEM_IDS.targetQueryField]?.[0]?.t).toBe("str");
    const index = new GraphIndex([...graph.values()], { derived: derivedWith({}) });
    const choices = [...(allowedRefIdsOf(field, graph, (query) => index.runDatalog(query)) ?? [])];
    expect(choices).toContain("unbound-command");
    expect(choices).toContain("unbound-call");
    expect(choices.some((id) => id.startsWith("sys.cmd.keyboard."))).toBe(true);
    expect(choices).not.toContain("sys.f.shortcut.keys");
  });
});

test("the bundled seed ships the same supertags", () => {
  const supertags = bundledSeed().filter((node) => typeRefsOf(node).includes(SYSTEM_IDS.tag));
  expect(supertags.map((node) => node.text).toSorted()).toEqual([
    "agent-provider",
    "approval-policy",
    "calendar",
    "call",
    "canvas",
    "comment",
    "day",
    "event",
    "facet",
    "google-account",
    "image source",
    "look",
    "migration",
    "occurrence",
    "ontology",
    "role",
    "script",
    "shortcut",
    "style",
    "visual",
    "week",
    "year",
  ]);
});

test("the scope definitions, commands and both view options belong to their family", () => {
  const names = bundledOwners();
  const ids = [
    ...Object.values(ONTOLOGY_IDS),
    viewOptionId(OntologyListView.id),
    viewOptionId(OntologyScopeView.id),
    extensionNodeId(ontologiesExtension.name),
  ];
  expect(
    [...names]
      .filter(([, name]) => name === ontologiesExtension.name)
      .map(([id]) => id)
      .toSorted(),
  ).toEqual(ids.toSorted());
});

for (const backend of STORE_BACKENDS) {
  test(`${backend}: opening the earlier seed adds only the family and its place in Extensions`, () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const root = yield* scratchRoot;
          yield* createStore(root, backend).pipe(Effect.provide(bunFileSystemLayer));
          const ctx = yield* openSession(root);
          const id = extensionNodeId(ontologiesExtension.name);
          const list = present(ctx.index.getNode(SYSTEM_IDS.extensionsRoot), "Extensions");
          yield* ctx.store.commitEffect(
            {
              upserts: [{ ...list, children: list.children.filter((child) => child !== id) }],
              deletes: [id],
            },
            { at: CONTRACT_AT },
          );
          const before = ctx.store.txTail.head();
          const old = yield* ctx.store.loadEffect;
          yield* openSession(root);
          const after = yield* ctx.store.loadEffect;
          expect(ctx.store.txTail.head()).toBe(before + 1);
          expect(after.find((n) => n.id === list.id)?.children).toEqual([
            ...list.children.filter((child) => child !== id),
            id,
          ]);
          expect(after.find((n) => n.id === id)?.text).toBe(ontologiesExtension.label);
          expect(canonicalJsonl(after.filter((n) => n.id !== list.id && n.id !== id))).toBe(
            canonicalJsonl(old.filter((n) => n.id !== list.id)),
          );
          yield* openSession(root);
          expect(ctx.store.txTail.head()).toBe(before + 1);
        }),
      ),
    ));
}
