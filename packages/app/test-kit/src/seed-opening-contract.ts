/**
 * Opening as a store contract property: a session opened over any backend is
 * a read, whatever the store held before — a fresh seed, a store an earlier
 * kb seeded, or a family's nodes this kb no longer folds (DESIGN.md →
 * Extension families → the seed is the bundled fold). `storeContract` lists
 * these with the rest; they are a file of their own only because the
 * contract's file is at its size cap.
 */
import {
  SYSTEM_IDS,
  VIEW_FAMILY_OPTIONS,
  declaredOptionId,
  extensionNodeId,
  fieldTypeValue,
  refValuesOf,
  typeRefsOf,
  viewOptionId,
  roleNodeId,
  type KbNode,
  type NodeId,
} from "@kb/model";
import { onWire } from "@kb/contracts";
import { expect } from "bun:test";
import { Effect } from "effect";
import { lockRecords, BUNDLED_DECLARATIONS } from "@kb/bundled";
import { persistEffect } from "@kb/operations";
import { IN_PROCESS_WIRE, invokeReceiptEffect, kbRuntimeLayer } from "@kb/runtime";
import { seedGoldenNodes } from "./seed-golden.ts";
import {
  CONTRACT_AT,
  backendRoot,
  openSession,
  stateOf,
  type StoreFactory,
} from "./store-session.ts";

const AT = CONTRACT_AT;

function plainNode(id: string, text: string): KbNode {
  return { id, text, props: {}, children: [], createdAt: AT, updatedAt: AT };
}

/**
 * Open the store at `root` twice and expect neither open to write: its nodes,
 * its fingerprint and its tail stay as they were. The opening properties
 * below differ only in what the store held before.
 */
const opensWithoutWriting = Effect.fn("storeContract.opensWithoutWriting")(function* (
  makeStore: StoreFactory,
  root: string,
) {
  const before = yield* stateOf(makeStore(root));
  yield* openSession(root);
  yield* openSession(root);
  expect(yield* stateOf(makeStore(root))).toEqual(before);
});

export function openingNeverWrites(makeStore: StoreFactory): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* backendRoot(makeStore);
        // The first open seeds a new store: a real migration, so it writes.
        yield* openSession(root);
        expect((yield* stateOf(makeStore(root))).tail).toBeGreaterThan(0);
        yield* opensWithoutWriting(makeStore, root);
      }),
    ),
  );
}

/**
 * A store seeded by an earlier kb — the seed golden, written as that kb's
 * first open wrote it — opens without a write: the seed's owners may move
 * between packages, but its ids and nodes do not (DESIGN.md → Extension
 * families → Ids are frozen data).
 */
export function goldenSeedOpensUnwritten(makeStore: StoreFactory): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* backendRoot(makeStore);
        yield* makeStore(root).commitEffect(
          { upserts: seedGoldenNodes(), deletes: [] },
          { at: AT },
        );
        yield* opensWithoutWriting(makeStore, root);
      }),
    ),
  );
}

/** Moving child tag and fill from to a family preserves both settings in place. */
export function tagsJoinEarlierStoreOnce(makeStore: StoreFactory): Promise<void> {
  const family = extensionNodeId("tags");
  const list = SYSTEM_IDS.extensionsRoot;
  const golden = seedGoldenNodes();
  const old = golden
    .filter((n) => n.id !== family)
    .map((n) => (n.id === list ? { ...n, children: n.children.filter((id) => id !== family) } : n));
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* backendRoot(makeStore);
        yield* makeStore(root).commitEffect({ upserts: old, deletes: [] }, { at: AT });
        const before = makeStore(root).txTail.entries().length;
        yield* openSession(root);
        const writes = makeStore(root).txTail.entries().slice(before);
        expect(writes).toHaveLength(1);
        expect(writes[0]?.ops.deletes).toEqual([]);
        expect(writes[0]?.ops.upserts.map((n) => n.id).toSorted()).toEqual(
          [family, list].toSorted(),
        );
        expect(writes[0]?.ops.upserts.find((n) => n.id === list)?.children).toEqual([
          ...(old.find((n) => n.id === list)?.children ?? []),
          family,
        ]);
        yield* opensWithoutWriting(makeStore, root);
      }),
    ),
  );
}

/** What the seed gained since an earlier kb: nodes, and on a node that kb had, a value of one field. */
interface Gained {
  readonly nodes?: readonly NodeId[];
  readonly values?: ReadonlyMap<NodeId, NodeId>;
}

/**
 * What the seed gained since an earlier kb reaches a store that kb seeded on
 * its first open, in exactly one write of the nodes it concerns and nothing
 * else. No later open writes.
 */
function additionsReachEarlierStoreOnce(
  makeStore: StoreFactory,
  { nodes = [], values = new Map() }: Gained,
): Promise<void> {
  const golden = seedGoldenNodes();
  const earlier = golden
    .filter((node) => !nodes.includes(node.id))
    .map((node) => {
      const field = values.get(node.id);
      return field === undefined ? node : without(node, field);
    });
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* backendRoot(makeStore);
        yield* makeStore(root).commitEffect({ upserts: earlier, deletes: [] }, { at: AT });
        const before = makeStore(root).txTail.entries().length;
        yield* openSession(root);
        const after = makeStore(root).txTail.entries();
        expect(after.length).toBe(before + 1);
        const write = after.at(-1)?.ops;
        expect(write?.deletes).toEqual([]);
        expect(write?.upserts.map(({ id }) => id).toSorted()).toEqual(
          [...nodes, ...values.keys()].toSorted(),
        );
        const loaded = new Map((yield* makeStore(root).loadEffect).map((node) => [node.id, node]));
        for (const { id, props } of golden) {
          const field = values.get(id);
          if (field === undefined) continue;
          expect(props[field]).toBeDefined();
          expect(loaded.get(id)?.props[field]).toEqual(props[field]);
        }
        yield* opensWithoutWriting(makeStore, root);
      }),
    ),
  );
}

/** The role schema and owner nodes reach an older store through the ordinary seed pass, once. */
export const providerRolesReachEarlierStoreOnce = (makeStore: StoreFactory): Promise<void> =>
  additionsReachEarlierStoreOnce(makeStore, {
    nodes: [
      SYSTEM_IDS.roleTag,
      SYSTEM_IDS.providerField,
      ...BUNDLED_DECLARATIONS.flatMap(({ roles }) =>
        (roles ?? []).map(({ role }) => roleNodeId(role)),
      ),
    ],
  });

export const lockReleaseFieldReachesEarlierStoreOnce = (makeStore: StoreFactory): Promise<void> =>
  additionsReachEarlierStoreOnce(makeStore, { nodes: [lockRecords.ids.extensionLockReleaseField] });

/** Trash, its fields and the mark they carry reach an older store the same way. */
export const trashReachesEarlierStoreOnce = (makeStore: StoreFactory): Promise<void> =>
  additionsReachEarlierStoreOnce(makeStore, {
    nodes: [
      SYSTEM_IDS.trash,
      SYSTEM_IDS.trashAtField,
      SYSTEM_IDS.trashFromField,
      SYSTEM_IDS.trashRankField,
      SYSTEM_IDS.weakField,
    ],
  });

/** So does the mark on the field a capture's receipt names its node in, a field that store had. */
export const weakReceiptReachesEarlierStoreOnce = (makeStore: StoreFactory): Promise<void> =>
  additionsReachEarlierStoreOnce(makeStore, {
    values: new Map([["sys.f.capture.result", SYSTEM_IDS.weakField]]),
  });

/** The hidden creation-record fields reach an older store through the ordinary seed pass, once. */
export const creationFieldReachesEarlierStoreOnce = (makeStore: StoreFactory): Promise<void> =>
  additionsReachEarlierStoreOnce(makeStore, {
    nodes: [SYSTEM_IDS.createdByField, SYSTEM_IDS.changedByOthersField],
  });

/**
 * A store an earlier kb seeded before the default view type existed, without
 * `sys.f.view.default` or any of its store and group choices, gains them
 * through the seed's fill-absent pass.
 */
export const defaultViewTypeReachesEarlierStoreOnce = (makeStore: StoreFactory): Promise<void> =>
  additionsReachEarlierStoreOnce(makeStore, {
    nodes: [SYSTEM_IDS.viewDefaultField],
    values: new Map(
      [
        SYSTEM_IDS.viewsRoot,
        ...BUNDLED_DECLARATIONS.flatMap(({ familyDefaultViews }) =>
          Object.keys(familyDefaultViews ?? {}).map((family) =>
            declaredOptionId(VIEW_FAMILY_OPTIONS, family),
          ),
        ),
      ].map((carrier) => [carrier, SYSTEM_IDS.viewDefaultField]),
    ),
  });

/** Whether two lists of ids hold the same ids in the same order. */
function sameOrder(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

/**
 * A fresh store lists its view types core's first, then each bundled
 * family's, in `BUNDLED_FAMILIES` order (DESIGN.md → Extension families →
 * the seed is the bundled fold), and that order is the one the seed golden
 * froze. A family that joins the list at the wrong place reorders every new
 * store; this names the rule where the golden alone would only show a diff.
 */
export function familyViewOrderOnOpening(makeStore: StoreFactory): Promise<void> {
  const declared = BUNDLED_DECLARATIONS.flatMap((declaration) =>
    (declaration.views ?? []).map((view) => viewOptionId(view.key.id)),
  );
  const frozen = seedGoldenNodes().find((node) => node.id === SYSTEM_IDS.viewsRoot)?.children ?? [];
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const ctx = yield* openSession(yield* backendRoot(makeStore));
        const listed = ctx.index.getNode(SYSTEM_IDS.viewsRoot)?.children ?? [];
        expect(
          sameOrder(listed, declared)
            ? null
            : `sys.views lists core's view types first, then each family's in BUNDLED_FAMILIES order; expected ${declared.join(", ")}, got ${listed.join(", ")}`,
        ).toBeNull();
        expect(
          sameOrder(listed, frozen)
            ? null
            : `BUNDLED_FAMILIES order is frozen data: a family joins the list where its view types keep the seed golden's sys.views order; the golden has ${frozen.join(", ")}, this kb seeds ${listed.join(", ")}`,
        ).toBeNull();
      }),
    ),
  );
}

/**
 * A store whose `sys.views` options an earlier kb listed in another order —
 * any store seeded before the fold put core's view types first — opens
 * without a write and keeps its order: the seed only appends an option a
 * store lacks, so a fresh store's order never reaches an existing one.
 */
export function viewTypeOrderSurvivesOpening(makeStore: StoreFactory): Promise<void> {
  const nodes = seedGoldenNodes().map((node) =>
    node.id === SYSTEM_IDS.viewsRoot ? { ...node, children: node.children.toReversed() } : node,
  );
  const earlier = nodes.find((node) => node.id === SYSTEM_IDS.viewsRoot)?.children;
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* backendRoot(makeStore);
        yield* makeStore(root).commitEffect({ upserts: nodes, deletes: [] }, { at: AT });
        yield* opensWithoutWriting(makeStore, root);
        const loaded = yield* makeStore(root).loadEffect;
        expect(loaded.find((node) => node.id === SYSTEM_IDS.viewsRoot)?.children).toEqual(earlier);
      }),
    ),
  );
}

/**
 * A store holding a family's seed that this kb does not fold — an extension
 * switched off or gone — keeps those nodes as they are: opening neither
 * deletes nor rewrites a view option or a field no seed declares. The data
 * outlives the code.
 */
export function unfoldedSeedNodesSurviveOpening(makeStore: StoreFactory): Promise<void> {
  const retiredView = "sys.view.retired.page";
  const retiredField = "sys.f.retired";
  const nodes = seedGoldenNodes().map((node) =>
    node.id === SYSTEM_IDS.viewsRoot
      ? { ...node, children: [...node.children, retiredView] }
      : node,
  );
  const unfolded: KbNode[] = [
    plainNode(retiredView, "Retired"),
    {
      ...plainNode(retiredField, "retired"),
      props: {
        [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }],
        [SYSTEM_IDS.fieldTypeField]: [fieldTypeValue("text")],
      },
    },
  ];
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* backendRoot(makeStore);
        yield* makeStore(root).commitEffect(
          { upserts: [...nodes, ...unfolded], deletes: [] },
          { at: AT },
        );
        yield* opensWithoutWriting(makeStore, root);
        const loaded = new Map((yield* makeStore(root).loadEffect).map((node) => [node.id, node]));
        expect(loaded.get(SYSTEM_IDS.viewsRoot)?.children.at(-1)).toBe(retiredView);
        expect(loaded.get(retiredField)?.text).toBe("retired");
      }),
    ),
  );
}

/**
 * A person's edits to seeded nodes, committed through the system-write rule
 * without force — a seeded list's new label, their child at its head, and
 * their field in a seeded tag's template — are theirs to keep: the next
 * open writes nothing over them (AGENTS.md → Data-plane freedom).
 */
export function personEditsToSeededNodesSurviveOpening(makeStore: StoreFactory): Promise<void> {
  const child = plainNode("n.mine", "mine");
  const field: KbNode = {
    ...plainNode("f.mine", "my field"),
    props: {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }],
      [SYSTEM_IDS.fieldTypeField]: [fieldTypeValue("text")],
    },
  };
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* backendRoot(makeStore);
        yield* makeStore(root).commitEffect(
          { upserts: seedGoldenNodes(), deletes: [] },
          { at: AT },
        );
        const ctx = yield* openSession(root);
        // Edited as the store holds them once open: a seeded list, and a seeded tag with a template.
        const list = ctx.nodes.find((node) => node.id === SYSTEM_IDS.viewsRoot);
        const tag = ctx.nodes.find(
          (node) =>
            typeRefsOf(node).includes(SYSTEM_IDS.tag) &&
            refValuesOf(node, SYSTEM_IDS.fieldsField).length > 0,
        );
        if (list === undefined || tag === undefined)
          throw new Error("the seed holds a list and a tag");
        const template = [
          ...(tag.props[SYSTEM_IDS.fieldsField] ?? []),
          { t: "ref" as const, v: field.id },
        ];
        const edits = [
          { ...list, text: "My view types", children: [child.id, ...list.children] },
          { ...tag, props: { ...tag.props, [SYSTEM_IDS.fieldsField]: template } },
          child,
          field,
        ];
        yield* persistEffect(ctx, { upserts: edits, deletes: [] }).pipe(
          Effect.provide(kbRuntimeLayer(ctx)),
        );
        yield* opensWithoutWriting(makeStore, root);
        const loaded = new Map((yield* makeStore(root).loadEffect).map((node) => [node.id, node]));
        expect(loaded.get(list.id)?.text).toBe("My view types");
        expect(loaded.get(list.id)?.children[0]).toBe(child.id);
        expect(refValuesOf(loaded.get(tag.id), SYSTEM_IDS.fieldsField).at(-1)).toBe(field.id);
      }),
    ),
  );
}

/** A removal through the action boundary survives a fresh session over the store. */
function seededRemoval(
  makeStore: StoreFactory,
  action: { id: string; input: unknown },
  check: (nodes: readonly KbNode[]) => void,
): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* backendRoot(makeStore);
        const ctx = yield* openSession(root);
        const receipt = yield* invokeReceiptEffect(ctx, onWire(IN_PROCESS_WIRE, action)).pipe(
          Effect.provide(kbRuntimeLayer(ctx)),
        );
        expect(receipt.status).toBe("succeeded");
        const reopened = yield* openSession(root);
        check(reopened.nodes);
        yield* opensWithoutWriting(makeStore, root);
      }),
    ),
  );
}

export function clearedSeedPropSurvivesOpening(makeStore: StoreFactory): Promise<void> {
  const id = "lens.all-mentions";
  const field = "sys.f.lens.cluster-by";
  return seededRemoval(
    makeStore,
    { id: "node.update", input: { id, unsetProps: [{ field }] } },
    (nodes) => {
      const lens = nodes.find((node) => node.id === id);
      expect(lens).toBeDefined();
      expect(lens?.props[field] ?? []).toEqual([]);
    },
  );
}

export function removedSeedNodeSurvivesOpening(makeStore: StoreFactory): Promise<void> {
  const id = "pin.approval.policies";
  return seededRemoval(makeStore, { id: "node.delete", input: { id } }, (nodes) => {
    expect(nodes.some((node) => node.id === id)).toBe(false);
    expect(nodes.some((node) => node.children.includes(id))).toBe(false);
  });
}

/** `node` without its values of field `key`. */
function without(node: KbNode, key: string): KbNode {
  return {
    ...node,
    props: Object.fromEntries(Object.entries(node.props).filter(([k]) => k !== key)),
  };
}

/**
 * A store an earlier kb seeded before tags had default view types — the
 * golden without `#canvas`'s, without the tag kind templating the field, and
 * without the field configuring tags — gains all three on its first open,
 * in exactly one write, and no later open writes (the seed's own passes: a
 * fill-absent prop, a kind's template).
 */
export function tagDefaultViewReachesEarlierStoreOnce(makeStore: StoreFactory): Promise<void> {
  const field = SYSTEM_IDS.viewDefaultField;
  const canvasTag = "sys.tag.canvas";
  const earlier = seedGoldenNodes().map((node) => {
    if (node.id === canvasTag) return without(node, field);
    if (node.id === field) return without(node, SYSTEM_IDS.configuresField);
    if (node.id !== SYSTEM_IDS.tag) return node;
    const template = (node.props[SYSTEM_IDS.fieldsField] ?? []).filter(
      (value) => !(value.t === "ref" && value.v === field),
    );
    return { ...node, props: { ...node.props, [SYSTEM_IDS.fieldsField]: template } };
  });
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* backendRoot(makeStore);
        yield* makeStore(root).commitEffect({ upserts: earlier, deletes: [] }, { at: AT });
        const before = makeStore(root).txTail.entries().length;
        yield* openSession(root);
        const after = makeStore(root).txTail.entries();
        expect(after.length).toBe(before + 1);
        const write = after.at(-1)?.ops;
        expect(write?.deletes).toEqual([]);
        expect(write?.upserts.map((node) => node.id).toSorted()).toEqual(
          [field, SYSTEM_IDS.tag, canvasTag].toSorted(),
        );
        const loaded = new Map((yield* makeStore(root).loadEffect).map((node) => [node.id, node]));
        expect(loaded.get(canvasTag)?.props[field]).toEqual([
          { t: "ref", v: viewOptionId("canvas.page") },
        ]);
        expect(loaded.get(SYSTEM_IDS.tag)?.props[SYSTEM_IDS.fieldsField]).toContainEqual({
          t: "ref",
          v: field,
        });
        yield* opensWithoutWriting(makeStore, root);
      }),
    ),
  );
}

/** Releasing a store has no graph or tail effect, and it can be repeated. */
export function releaseLeavesStoreUnchanged(makeStore: StoreFactory): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* backendRoot(makeStore);
        const held = makeStore(root);
        yield* held.commitEffect(
          { upserts: [plainNode("n-release", "Release check")], deletes: [] },
          { at: AT },
        );
        const before = yield* stateOf(held);
        yield* held.closeEffect;
        yield* held.closeEffect;
        const reopened = yield* Effect.acquireRelease(
          Effect.sync(() => makeStore(root)),
          (store) => store.closeEffect,
        );
        expect(yield* stateOf(reopened)).toEqual(before);
      }),
    ),
  );
}
