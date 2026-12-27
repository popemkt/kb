/**
 * The extension contract: what every family promises (DESIGN.md → Extension
 * families → Enforcement), written once and run over each of them. The
 * server's resolved bundled list runs it from `@kb/runtime`'s tests, and the
 * agent, which its host composes, from `@kb/cli`'s, so a promise one family
 * keeps and another breaks goes red.
 *
 * What it proves:
 * - the entry plugin takes its name from the declaration;
 * - the family loads, and unloads leaving nothing behind;
 * - the views the entry contributes are exactly the views the declaration
 *   lists, so no family reaches the catalog past its declaration;
 * - its seed folds beside the bundled one with no id owned twice, and every
 *   view it declares has an option in that fold;
 * - its own node is in that fold, named by its label and filed under
 *   `sys.extensions`, and switching the family writes the switch on it and
 *   nothing else;
 * - it owns what it seeds: the fold names it the owner of each node it
 *   seeds, a store of every backend answers `:node/owner` so, and an id its
 *   seed hands to another declaration answers that one's node, while
 *   opening the store writes nothing;
 * - its settings (`extension.settings`) are exactly the system fields the
 *   fold seeds that configure its node, the switch left out, each
 *   writable on that node by the system-write rule;
 * - its footprint (`extension.footprint`) is its seed's rows, loaded or
 *   not, and, only while its host holds it, exactly what that host's kernel
 *   holds of it, each action in its own `ext.<name>` namespace;
 * - that fold has one provider of the default view type, which provides the
 *   view it names, and the fold refuses a default this family would provide
 *   beside another provider or name without providing it;
 * - every text body its entry contributes renders its key's default
 *   settings, and so does its figure where it draws one;
 * - its host composes it as the store switches it ({@link SwitchingHost}):
 *   as its declaration has it by default where no switch is written; an
 *   optional family switched off is neither held nor reported on, and
 *   switched back on is both again, on the same host, without a restart;
 *   a required family is held and reported on whatever its switch node
 *   says, so nothing that depends on it (a gate such as `docs.check`) can
 *   be switched away.
 *
 * Chart and code are the families with a subject for the seed, view and
 * text promises, canvas for the seed and view promises, and lab, which seeds
 * nothing, for the view promise; canvas and lab have no text of their own.
 * What a figure draws needs the host's painter or engine, so the runtime's
 * tests assert each one's drawn figure by name. The browser
 * half — every view a family gives the UI has a key in the page's catalog —
 * is the UI's view contract (`view-contract.test.tsx` in `@kb/ui`), which
 * runs over the page kernel.
 */
import { describe, expect, test } from "bun:test";
import { Effect, Result, type Scope } from "effect";
import { BUNDLED_DECLARATIONS, derivedOf } from "@kb/bundled";
import {
  ActionPoint,
  NO_SWITCHES,
  holdsFamily,
  ViewKeyPoint,
  switchWrites,
  type ExtensionDeclaration,
  type ExtensionRow,
  type FamilyKernel,
  type NodeLookup,
} from "@kb/contracts";
import {
  SYSTEM_IDS,
  TAG_VIEWS,
  extensionNodeId,
  familyDefaultViewOf,
  isWritableField,
  present,
  settingsOf,
  viewOptionId,
} from "@kb/model";
import {
  TAG_VIEW_CLAIMS,
  claimedTagViews,
  ensureSystemSeed,
  foldSeed,
  type SeedSource,
  type SeedView,
} from "@kb/seed";
import { extensionSettingsEffect, familyFootprint } from "@kb/operations";
import { makeKernel, type Kernel, type Plugin } from "@kb/plugin";
import { GraphIndex, type KbIndex } from "@kb/query";
import { STORE_BACKENDS, bunFileSystemLayer, createStore, kbRuntimeLayer } from "@kb/runtime";
import { FRAME_VIEW_FAMILY, paramsFromProps } from "@kb/views";
import { CONTRACT_AT, openSession, scratchRoot } from "./store-session.ts";

/**
 * A host that composes the family as a store switches it: the registry for
 * a bundled family, the `kb ui` server for one it hosts. `compose` brings
 * the host to the store `nodeOf` reads, and says what the host reports of
 * the family (its `kb.manifest` row) and the kernel it holds it in. It is
 * called again on the same host, so switching back is held to happen
 * without a restart.
 */
export interface SwitchingHost {
  /** The source its kernel's footprint rows carry. */
  readonly source: FamilyKernel["source"];
  /**
   * A fresh root the host opens the family in, removed when the scope
   * closes: any root for a bundled or hosted family, whose seed every store
   * folds; for a repository extension, one whose `.kb/extensions` holds it.
   */
  readonly root: Effect.Effect<string, never, Scope.Scope>;
  readonly compose: (
    nodeOf: NodeLookup,
  ) => Effect.Effect<{ readonly row: ExtensionRow | undefined; readonly kernel: Kernel }>;
}

/** A store holding only `declaration`'s switch, written to `on`. */
function switched(declaration: ExtensionDeclaration, on: boolean): NodeLookup {
  const nodes = new Map(
    switchWrites(declaration, on, NO_SWITCHES, CONTRACT_AT).map((node) => [node.id, node]),
  );
  return (id) => nodes.get(id);
}

/**
 * The seed fold this family is opened under: the bundled declarations, which
 * already hold a bundled family, plus this one when it is a host plugin.
 */
function foldWith(declaration: ExtensionDeclaration): readonly ExtensionDeclaration[] {
  return BUNDLED_DECLARATIONS.includes(declaration)
    ? BUNDLED_DECLARATIONS
    : [...BUNDLED_DECLARATIONS, declaration];
}

/** `declaration`'s fold with `declaration` replaced by `as`, and every other source's default kept or dropped. */
function foldAs(
  declaration: ExtensionDeclaration,
  as: SeedSource,
  others: "keep" | "drop",
): readonly SeedSource[] {
  return [
    ...foldWith(declaration)
      .filter((source) => source !== declaration)
      .map((source) => (others === "keep" ? source : { ...source, defaultView: undefined })),
    as,
  ];
}

/** The default view type promises: one provider, which provides it, and the fold's refusals. */
function defaultViewPromises(declaration: ExtensionDeclaration): void {
  test("its fold has one provider of the default view type, which provides that view", () => {
    const providers = foldWith(declaration).filter((source) => source.defaultView !== undefined);
    expect(providers.map((source) => source.name)).toHaveLength(1);
    for (const { views, defaultView } of providers) {
      const provided = (views ?? []).map(({ key }): string => key.id);
      expect(provided).toContain(defaultView?.id ?? "none");
    }
  });

  test("its view commands and group defaults come from its view keys", () => {
    const sources = foldWith(declaration);
    expect(
      sources.filter((source) => source.familyDefaultViews?.[FRAME_VIEW_FAMILY] !== undefined),
    ).toHaveLength(1);
    const { nodes, owners } = foldSeed(sources, CONTRACT_AT);
    const byId = new Map(nodes.map((node) => [node.id, node]));
    for (const { key } of declaration.views ?? []) {
      if (key.command === undefined) continue;
      expect(owners.get(key.command)).toBe(declaration.name);
      expect(byId.get(key.command)?.text).toBe(`View as: ${key.label}`);
    }
    for (const [family, key] of Object.entries(declaration.familyDefaultViews ?? {})) {
      expect(key.family).toBe(family);
      expect(familyDefaultViewOf(family, (id) => byId.get(id))).toBe(key.option);
      const rival: SeedView = { id: "contract.rival", label: "Rival", family };
      expect(() =>
        foldSeed(
          [
            ...foldWith(declaration),
            {
              name: "contract.rival",
              label: "Rival",
              views: [{ key: rival }],
              familyDefaultViews: { [family]: rival },
            },
          ],
          CONTRACT_AT,
        ),
      ).toThrow(/provided twice/);
    }
  });

  test("the fold refuses a default it provides beside another provider", () => {
    const own: SeedView = { id: `${declaration.name}.contract-default`, label: "Own" };
    const rival: SeedView = { id: "contract.rival-default", label: "Rival" };
    const providing: SeedSource = {
      ...declaration,
      views: [...(declaration.views ?? []), { key: own }],
      defaultView: own,
    };
    const sources = [
      ...foldAs(declaration, providing, "keep"),
      { name: "contract.rival", label: "Rival", views: [{ key: rival }], defaultView: rival },
    ];
    expect(() => foldSeed(sources, CONTRACT_AT)).toThrow(/provided twice/);
  });

  test("each tag it claims shows a view it provides in its role, and a rival claim on it is refused", () => {
    const provided = (declaration.views ?? []).map(({ key }): string => key.id);
    for (const { role, tag, view } of claimedTagViews(declaration)) {
      expect(provided).toContain(view.id);
      const seeded = foldSeed(foldWith(declaration), CONTRACT_AT).nodes.find((n) => n.id === tag);
      expect(seeded?.props[TAG_VIEWS[role].field]).toEqual([
        { t: "ref", v: viewOptionId(view.id) },
      ]);
      const rival: SeedView = { id: "contract.rival-tag-view", label: "Rival" };
      const sources = [
        ...foldWith(declaration),
        {
          name: "contract.rival",
          label: "Rival",
          views: [{ key: rival }],
          [TAG_VIEW_CLAIMS[role]]: { [tag]: rival },
        },
      ];
      expect(() => foldSeed(sources, CONTRACT_AT)).toThrow(/provided twice/);
    }
  });

  test("the fold refuses a default it names without providing that view", () => {
    const stray: SeedSource = {
      ...declaration,
      defaultView: { id: `${declaration.name}.contract-unprovided`, label: "Unprovided" },
    };
    expect(() => foldSeed(foldAs(declaration, stray, "drop"), CONTRACT_AT)).toThrow(
      /provides no such view/,
    );
  });
}

/** The ids `index` holds owned by `owner`'s node. */
function ownedIn(index: KbIndex, owner: string): readonly string[] {
  const edn = `[:find ?id :where [?e :node/id ${JSON.stringify(extensionNodeId(owner))}] [?n :node/owner ?e] [?n :node/id ?id]]`;
  return index
    .runDatalog(edn)
    .flatMap(([id]) => (typeof id === "string" ? [id] : []))
    .toSorted();
}

/** `source` with its node `id`, and where it puts it: what files it, and what opens in it; or all but those. */
function seedOf(source: ExtensionDeclaration, id: string, which: "only" | "but") {
  const is = (other: string) => (other === id) === (which === "only");
  return {
    seed: (at: string) => (source.seed?.(at) ?? []).filter((node) => is(node.id)),
    files: Object.fromEntries(
      Object.entries(source.files ?? {}).map(([list, ids]) => [list, ids.filter(is)]),
    ),
    nodeViews: Object.fromEntries(
      Object.entries(source.nodeViews ?? {}).filter(([, view]) => is(view)),
    ),
  };
}

/**
 * The ownership promises: the fold says what the family seeds, every store
 * answers it as `:node/owner`, and an id that moves to another declaration
 * changes its answer without a write.
 */
function ownershipPromises(declaration: ExtensionDeclaration, host: SwitchingHost): void {
  const own = extensionNodeId(declaration.name);
  const { owners } = foldSeed(foldWith(declaration), CONTRACT_AT);
  const seeded = [...owners].flatMap(([id, owner]) => (owner === declaration.name ? [id] : []));

  for (const backend of STORE_BACKENDS) {
    test(`its seed is owned by it, and a ${backend} store answers so when reopened`, () =>
      Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            expect(seeded).toContain(own);
            const root = yield* host.root;
            yield* createStore(root, backend).pipe(Effect.provide(bunFileSystemLayer));
            yield* openSession(root);
            const reopened = yield* openSession(root);
            // Its own node is the owner, never owned.
            expect(ownedIn(reopened.index, declaration.name)).toEqual(
              seeded.filter((id) => id !== own).toSorted(),
            );
          }),
        ),
      ));
  }

  const [moved] = declaration.seed?.(CONTRACT_AT) ?? [];
  const receiver = foldWith(declaration).find((source) => source !== declaration);
  if (moved === undefined || receiver === undefined) return;
  test("an id its seed hands to another declaration is answered by that one, and opening writes nothing", () => {
    const before = foldSeed(foldWith(declaration), CONTRACT_AT);
    // The node goes with where its declaration puts it, which only what seeds a node may say.
    const handed = seedOf(declaration, moved.id, "only");
    const after = foldWith(declaration).map((source) => {
      if (source === declaration) return { ...source, ...seedOf(source, moved.id, "but") };
      if (source !== receiver) return source;
      const lists = Object.entries(handed.files).map(([list, ids]) => [
        list,
        [...(source.files?.[list] ?? []), ...ids],
      ]);
      return {
        ...source,
        seed: (at: string) => [...(source.seed?.(at) ?? []), ...handed.seed(at)],
        files: { ...source.files, ...Object.fromEntries(lists) },
        nodeViews: { ...source.nodeViews, ...handed.nodeViews },
      };
    });
    const stored = ensureSystemSeed([], before).nodes;
    const afterFold = foldSeed(after, CONTRACT_AT);
    const reopened = ensureSystemSeed(stored, afterFold);
    expect({ seeded: reopened.seeded, deletes: reopened.deletes }).toEqual({
      seeded: false,
      deletes: [],
    });
    const index = new GraphIndex(stored, { derived: derivedOf(after, afterFold) });
    expect(ownedIn(index, receiver.name)).toContain(moved.id);
    expect(ownedIn(index, declaration.name)).not.toContain(moved.id);
  });
}

/**
 * The settings promise: what `extension.settings` lists for the family is
 * what `settingsOf` reads of its fold for its node (the one reader, so the
 * action and every page agree), each setting whole (its label, type,
 * cardinality and options); the switch is never among them; and each one is
 * a field a person may write on that node.
 */
function settingsPromises(declaration: ExtensionDeclaration, host: SwitchingHost): void {
  test("its settings are what the reader reads of its fold for its node, each writable there", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const own = extensionNodeId(declaration.name);
          const folded = foldSeed(foldWith(declaration), CONTRACT_AT).nodes;
          const byId = new Map(folded.map((node) => [node.id, node]));
          const declared = settingsOf(folded, (id) => byId.get(id), own);
          const ctx = yield* openSession(yield* host.root);
          const answer = yield* extensionSettingsEffect({ name: declaration.name }).pipe(
            Effect.provide(kbRuntimeLayer(ctx)),
          );
          expect(answer.extensions.map((e) => e.name)).toEqual([declaration.name]);
          const listed = answer.extensions.flatMap((e) => e.settings);
          expect(listed.map(({ values: _values, ...setting }) => setting)).toEqual(
            declared.map((setting) => ({ ...setting, options: [...setting.options] })),
          );
          expect(listed.map((s) => s.field)).not.toContain(SYSTEM_IDS.extensionEnabledField);
          for (const { field } of listed) {
            expect(isWritableField({ id: own }, field, ctx.index.getNode(field))).toBe(true);
          }
        }),
      ),
    ));
}

/**
 * The footprint promise: a family's rows are its seed's, whether it is
 * loaded or not, and, only while its host holds it, exactly what that
 * host's kernel holds of it, each action in its own namespace.
 */
function footprintPromises(
  declaration: ExtensionDeclaration,
  entry: Plugin,
  host: SwitchingHost,
): void {
  test("its footprint is its seed, and while it is loaded exactly what its host holds of it", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const ctx = yield* openSession(yield* host.root);
          const states = declaration.required === undefined ? [false, true, false] : [true];
          for (const on of states) {
            const { kernel } = yield* host.compose(switched(declaration, on));
            const rows = familyFootprint(ctx.index, declaration.name, [
              { source: host.source, kernel },
            ]);
            const seed = rows.filter((row) => row.source === "seed");
            const runtime = rows.filter((row) => row.source !== "seed");
            expect({ on, seed: seed.map((row) => [row.id, row.enabled]) }).toEqual({
              on,
              seed: ownedIn(ctx.index, declaration.name).map((id) => [id, on]),
            });
            expect({ on, runtime: runtime.map((row) => [row.kind, row.id]) }).toEqual({
              on,
              runtime: on
                ? kernel.contributionsOf(entry.name).map(({ point, id }) => [point, id])
                : [],
            });
            const stray = runtime
              .filter((row) => row.kind === ActionPoint.name)
              .filter((row) => !row.id.startsWith(`ext.${declaration.name}.`));
            expect(stray).toEqual([]);
          }
        }),
      ),
    ));
}

/** The switch promises: how the family's host composes it as the store switches it. */
function switchPromises(
  declaration: ExtensionDeclaration,
  entry: Plugin,
  host: SwitchingHost,
): void {
  /** What the host holds and reports of the family over `nodeOf`. */
  const composed = (nodeOf: NodeLookup) =>
    host.compose(nodeOf).pipe(
      Effect.map(({ row, kernel }) => ({
        enabled: row?.enabled,
        required: row?.required,
        // Held means loaded: a family may contribute nothing on this host (its
        // backdrops are the page's), and still be held.
        held: holdsFamily({ source: host.source, kernel }, entry.name),
      })),
    );

  test("with no switch written, its host composes it as its declaration has it by default", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const on = declaration.optional?.byDefault !== "off";
        expect(yield* composed(NO_SWITCHES)).toEqual({
          enabled: on,
          required: declaration.required,
          held: on,
        });
      }),
    ));

  // A family is switchable or required, so it is held to the one promise that reads its switch.
  if (declaration.required === undefined) {
    test("switched off, its host neither holds nor reports it; switched on, both return, on the same host", () =>
      Effect.runPromise(
        Effect.gen(function* () {
          for (const on of [false, true, false, true]) {
            expect({ on, ...(yield* composed(switched(declaration, on))) }).toEqual({
              on,
              enabled: on,
              required: undefined,
              held: on,
            });
          }
        }),
      ));
  } else {
    test("it is required: a switch written off is ignored, so nothing that depends on it is switched away", () =>
      Effect.runPromise(
        Effect.gen(function* () {
          expect(yield* composed(switched(declaration, false))).toEqual({
            enabled: true,
            required: declaration.required,
            held: true,
          });
        }),
      ));
  }
}

/**
 * Run every promise over one family: its declaration, the entry a host loads
 * for it, and the host that composes it as the store switches it.
 */
export function extensionContract(
  declaration: ExtensionDeclaration,
  entry: Plugin,
  host: SwitchingHost,
): void {
  describe(`extension contract: ${declaration.name}`, () => {
    test("its entry plugin takes its name from its declaration", () => {
      expect(entry.name).toBe(declaration.name);
    });

    test("it loads, and unloads leaving nothing behind", () =>
      Effect.runPromise(
        Effect.gen(function* () {
          const kernel = makeKernel({ host: "registry" });
          yield* kernel.load(entry);
          expect(kernel.plugins().map((plugin) => plugin.name)).toContain(entry.name);
          expect(kernel.plugins().filter((plugin) => plugin.status === "failed")).toEqual([]);
          yield* kernel.unload(entry.name);
          expect(kernel.plugins()).toEqual([]);
          expect(kernel.contributionsOf(entry.name)).toEqual([]);
        }),
      ));

    test("the views it contributes are exactly the views it declares", () =>
      Effect.runPromise(
        Effect.gen(function* () {
          const kernel = makeKernel({ host: "registry" });
          yield* kernel.load(entry);
          const contributed = kernel.contributions(ViewKeyPoint).map((view) => view.id);
          yield* kernel.shutdown;
          expect(contributed.toSorted()).toEqual(
            (declaration.views ?? []).map((view) => view.key.id).toSorted(),
          );
        }),
      ));

    test("its seed folds beside the bundled one with no id owned twice", () => {
      expect(() => foldSeed(foldWith(declaration), CONTRACT_AT)).not.toThrow();
    });

    test("its node is in the fold, named by its label, holding what it files there, and switching it writes only its switch", () => {
      const fold = foldSeed(foldWith(declaration), CONTRACT_AT).nodes;
      const node = present(
        fold.find(({ id }) => id === extensionNodeId(declaration.name)),
        `${declaration.name}'s node is in the fold`,
      );
      // It holds what the family files under it, and nothing else.
      expect(node).toMatchObject({
        text: declaration.label,
        props: {},
        children: declaration.files?.[node.id] ?? [],
      });
      const list = fold.find(({ id }) => id === SYSTEM_IDS.extensionsRoot);
      expect(list?.children).toContain(node.id);
      const seeded = new Map(fold.map((seed) => [seed.id, seed]));
      const [written, ...more] = switchWrites(declaration, true, (id) => seeded.get(id), "later");
      expect(more).toEqual([]);
      expect(written).toEqual({
        ...node,
        props: { ...node.props, [SYSTEM_IDS.extensionEnabledField]: [{ t: "bool", v: true }] },
        updatedAt: "later",
      });
    });

    test("every view it declares has an option in the fold", () => {
      const seeded = new Set(
        foldSeed(foldWith(declaration), CONTRACT_AT).nodes.map((node) => node.id),
      );
      const orphans = (declaration.views ?? [])
        .map((view) => view.key.id)
        .filter((id) => !seeded.has(viewOptionId(id)));
      expect(orphans).toEqual([]);
    });

    test("every text body it contributes renders its key's default settings", () =>
      Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const ctx = yield* openSession(yield* scratchRoot);
            const kernel = makeKernel({ host: "registry" });
            yield* kernel.load(entry);
            const views = kernel.contributions(ViewKeyPoint).map(({ value }) => value);
            yield* kernel.shutdown;
            for (const view of views) {
              if (view.text === undefined) continue;
              const { key } = view;
              const params = paramsFromProps(key, {}, null, () => {});
              expect(Result.isFailure(params) ? `${key.id}: ${params.failure}` : null).toBeNull();
              if (Result.isFailure(params)) continue;
              const said = view.text(ctx, params.success, null);
              expect(said.body.every((line) => typeof line === "string")).toBe(true);
              if (said.figure === undefined) continue;
              const figure = yield* said.figure;
              expect(figure === null || typeof figure === "string").toBe(true);
            }
          }),
        ),
      ));

    defaultViewPromises(declaration);
    ownershipPromises(declaration, host);
    settingsPromises(declaration, host);
    footprintPromises(declaration, entry, host);
    switchPromises(declaration, entry, host);
  });
}
