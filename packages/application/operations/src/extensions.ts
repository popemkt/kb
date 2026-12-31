/**
 * The extensions as actions: `extension.switch`, the checked write of a
 * family's switch, `extension.footprint`, the read of what a family adds,
 * `extension.list`, the report of every extension the host composes, and
 * `extension.settings`, the settings each extension's node has.
 *
 * `extension.switch`: turn a family on or off for this store
 * (DESIGN.md → Extension families → optional is a server-side load
 * decision). It writes the family's switch node (`switchWrites`), so the
 * registry loads the family, or leaves it out, from the next call on, and
 * `kb.manifest` reports it so. The switch is a setting of every extension's
 * node, so this is the checked verb over a write `node.update` could make
 * too: it refuses a family that is unknown or required, and commits
 * through the same system-write rule (`persistEffect`) as every write.
 * The Extensions page's switch calls it, and so may the CLI. It changes which
 * code the server loads, which is what a governing policy would decide
 * about; none ships for now (DESIGN.md → Action registry → Current stance).
 */
import { checkOn } from "./write-refusal.ts";
import { Effect } from "effect";
import { z } from "zod";
import {
  ExtensionCatalog,
  CurrentReactions,
  ExtensionFailures,
  IgnoredRootFiles,
  ExtensionImpactSchema,
  ExtensionReportSchema,
  ExtensionSettingsSchema,
  FamilyKernels,
  FootprintRowSchema,
  KbCtx,
  holdsFamily,
  orderedPoints,
  orderedRoles,
  organisationOf,
  runtimeFootprint,
  switchWrites,
  type ActionDefinition,
  type KbContext,
  type CatalogRow,
  type FamilyKernel,
  type FootprintRow,
  type KbStore,
} from "@kb/contracts";
import {
  SYSTEM_IDS,
  currentIso,
  domainError,
  extensionNameOf,
  extensionNodeId,
  settingsOf,
  typeRefsOf,
  type DomainError,
} from "@kb/model";
import { type NodeIndex, type KbIndex, KbIndexService } from "@kb/query";
import { seedReferences, switchImpact } from "./extension-impact.ts";
import { persistPlannedEffect } from "./session.ts";

export function heldState(
  ctx: KbContext<NodeIndex>,
  name: string,
  row?: CatalogRow,
  remaining?: boolean,
) {
  const state: Record<string, unknown> = {};
  for (const part of ctx.rules.held) {
    const value = part.of(extensionNodeId(name), ctx.index.stored, row).state(remaining);
    if (value !== undefined) state[part.name] = value;
  }
  return state;
}

const switchInput = z.object({ name: z.string().min(1), on: z.boolean() });

export const extensionSwitchDef = {
  id: "extension.switch",
  title: "Switch an extension",
  description:
    "Turn an extension on or off for this kb: the server loads it, or leaves it out, from the next call on. Every extension can be switched except one kb.manifest lists with `required` (its reason)",
  mode: { kind: "write" } as const,
  inputSchema: switchInput,
  outputSchema: z
    .object({
      name: z.string(),
      on: z.boolean(),
    })
    .catchall(z.unknown()),
} satisfies ActionDefinition;

const switchableExtension = Effect.fn("extension.switchable")(function* (
  name: string,
): Effect.fn.Return<CatalogRow, DomainError, ExtensionCatalog> {
  // A family a host composes (the agent, by `kb ui`) is in this catalog only where that host
  // runs, so only there can its switch be written. GAP [[01M43H3T8XEMTNBARC024PZD2W]]
  const row = (yield* ExtensionCatalog).find((candidate) => candidate.name === name);
  if (row === undefined) {
    return yield* domainError("not_found", `no extension named ${name}`, { name });
  }
  if (row.required !== undefined) {
    return yield* domainError(
      "invalid_input",
      `${name} is required, so it is on wherever it is loaded: ${row.required}`,
      { name },
    );
  }
  return row;
});

const switchBlockers = Effect.fn("extension.switchBlockers")(function* (
  row: CatalogRow,
  on: boolean,
) {
  if (!on || row.selection === undefined) return [];
  const requirements = yield* row.selection.requirements.pipe(
    Effect.mapError((error) => domainError("invalid_input", error.message)),
  );
  return requirements.filter(({ from }) => from === null).map(({ name }) => name);
});

export const extensionSwitchEffect = Effect.fn("extension.switch")(function* (
  input: z.infer<typeof extensionSwitchDef.inputSchema>,
): Effect.fn.Return<
  z.infer<typeof extensionSwitchDef.outputSchema>,
  DomainError,
  ExtensionCatalog | KbCtx | KbStore
> {
  const row = yield* switchableExtension(input.name);
  const ctx = yield* KbCtx;
  yield* persistPlannedEffect(ctx, () =>
    Effect.gen(function* () {
      const blockedBy = yield* switchBlockers(row, input.on);
      if (blockedBy.length > 0) {
        return yield* domainError(
          "invalid_input",
          `${row.name} needs ${blockedBy.join(", ")} before it can be switched on`,
          { name: row.name, blockedBy },
        );
      }
      const upserts = switchWrites(row, input.on, (id) => ctx.index.getNode(id), yield* currentIso);
      return { upserts, deletes: [] };
    }),
  );
  return { ...input, ...heldState(ctx, row.name, row) };
});

export const extensionImpactDef = {
  id: "extension.impact",
  title: "Preview an extension switch",
  description:
    "Preview what switching an optional extension on or off would pause, degrade, resume or restore in this host and store",
  mode: { kind: "read" } as const,
  inputSchema: switchInput,
  outputSchema: ExtensionImpactSchema,
} satisfies ActionDefinition;

export const extensionImpactEffect = Effect.fn("extension.impact")(function* (
  input: z.infer<typeof switchInput>,
) {
  const row = yield* switchableExtension(input.name);
  const blockedBy = yield* switchBlockers(row, input.on);
  const kernels = yield* FamilyKernels;
  const index = yield* KbIndexService;
  const impact = {
    ...switchImpact(row, input.on, kernels, seedReferences(index).get(row.name) ?? []),
    ...heldState(yield* KbCtx, row.name, row),
  };
  return blockedBy.length === 0
    ? impact
    : { ...impact, blockedBy, resumes: [], restores: [], unresolved: [] };
});

export const extensionFootprintDef = {
  id: "extension.footprint",
  title: "An extension's footprint",
  description:
    "What each extension adds to this kb, or the one named: the nodes its declaration seeds, each with its kind, and what its plugins contribute to the hosts running now (actions, templates, views, channels), each with the point it went to, and whether the extension is loaded",
  mode: { kind: "read" } as const,
  inputSchema: z.object({ name: z.string().min(1).optional() }),
  outputSchema: z.object({ rows: z.array(FootprintRowSchema) }),
} satisfies ActionDefinition;

/** What `family`'s declaration seeds, as `index` answers `:node/owner`, in id order. */
export function seedIds(index: KbIndex, family: string): string[] {
  const owner = JSON.stringify(extensionNodeId(family));
  return index
    .runDatalog(`[:find ?id :where [?e :node/id ${owner}] [?n :node/owner ?e] [?n :node/id ?id]]`)
    .flatMap(([id]) => (typeof id === "string" ? [id] : []))
    .toSorted();
}

function seedFootprint(index: KbIndex, family: string, enabled: boolean): FootprintRow[] {
  return seedIds(index, family).map((id) => ({
    family,
    kind: typeRefsOf(index.getNode(id))[0] ?? "node",
    id,
    enabled,
    source: "seed",
  }));
}

/** A family's whole footprint over `index` and `kernels`: its seed's rows, then each kernel's. */
export function familyFootprint(
  index: KbIndex,
  family: string,
  kernels: readonly FamilyKernel[],
): FootprintRow[] {
  const enabled = kernels.some((held) => holdsFamily(held, family));
  return [
    ...seedFootprint(index, family, enabled),
    ...kernels.flatMap((held) => runtimeFootprint(family, held)),
  ];
}

/**
 * `extension.footprint`: the rows of every extension the store has a node
 * for under `sys.extensions`, core's included, or of the one named. Data
 * rows read the index's `:node/owner`, so they hold whether the family is
 * loaded or not; runtime rows read the kernels this host holds families in
 * (`FamilyKernels`), so a family switched off has none.
 */
export const extensionFootprintEffect = Effect.fn("extension.footprint")(function* (
  input: z.infer<typeof extensionFootprintDef.inputSchema>,
): Effect.fn.Return<
  z.infer<typeof extensionFootprintDef.outputSchema>,
  DomainError,
  FamilyKernels | KbIndexService
> {
  const index = yield* KbIndexService;
  const kernels = yield* FamilyKernels;
  const families = (index.getNode(SYSTEM_IDS.extensionsRoot)?.children ?? []).flatMap(
    (id) => extensionNameOf(id) ?? [],
  );
  const named =
    input.name === undefined ? families : families.filter((name) => name === input.name);
  if (input.name !== undefined && named.length === 0) {
    return yield* domainError("not_found", `no extension named ${input.name}`, {
      name: input.name,
    });
  }
  return { rows: named.flatMap((family) => familyFootprint(index, family, kernels)) };
});

export const extensionListDef = {
  id: "extension.list",
  title: "List the extensions",
  description:
    "Every extension this kb composes, on or off, with its tags, requirements, what it provides, what references its seed, and why any failed; each live point with its spec, owner and contributors in order; and refused repository extensions, an untrusted one with its digest",
  mode: { kind: "read" } as const,
  inputSchema: z.object({}),
  outputSchema: ExtensionReportSchema,
} satisfies ActionDefinition;

/**
 * `extension.list`: the catalog's rows, each with how its plugins sit in
 * every kernel this host holds families in (`organisationOf`), the ordered
 * points of those kernels, the active checks and the modules discovery refused. `kb ext list`
 * prints it and the page's Settings draws it.
 */
export const extensionListEffect = Effect.fn("extension.list")(function* (): Effect.fn.Return<
  z.infer<typeof extensionListDef.outputSchema>,
  DomainError,
  ExtensionCatalog | ExtensionFailures | FamilyKernels | IgnoredRootFiles | KbCtx | KbIndexService
> {
  const kernels = yield* FamilyKernels;
  const failures = (yield* CurrentReactions).failures();
  const references = seedReferences(yield* KbIndexService);
  const ctx = yield* KbCtx;
  return {
    extensions: (yield* ExtensionCatalog).map((row) => ({
      ...row,
      ...organisationOf(row.name, kernels, failures),
      referencedBy: references.get(row.name) ?? [],
      ...heldState(ctx, row.name, row),
    })),
    points: orderedPoints(kernels),
    checks: ctx.rules.checks
      .filter((rule) => checkOn(rule, ctx.index.stored))
      .map(({ family, kind }) => ({ family: family.name, kind })),
    roles: orderedRoles(kernels),
    failures: [
      ...(yield* ExtensionFailures),
      ...(yield* (yield* IgnoredRootFiles).notices(ctx.root)),
    ],
  };
});

export const extensionSettingsDef = {
  id: "extension.settings",
  title: "An extension's settings",
  description:
    "The settings of every extension's node, core's included, or of the one named: each a field that configures that node (sys.f.configures), with its type, whether it takes one value, its options where it is an option set, and the values the node holds now. Write one with node.update on the extension's node (kb set sys.extension.<name> <field> <value>); the on/off switch is extension.switch's and is not listed",
  mode: { kind: "read" } as const,
  inputSchema: z.object({ name: z.string().min(1).optional() }),
  outputSchema: ExtensionSettingsSchema,
} satisfies ActionDefinition;

/**
 * `extension.settings`: for every node under `sys.extensions` (the list
 * `extension.footprint` walks, core's included) that has a setting, or for
 * the one named whatever it has, the settings `settingsOf` reads for it,
 * each with the values the node holds. The page's Settings and Extensions
 * pages read the same `settingsOf` over their replica.
 */
export const extensionSettingsEffect = Effect.fn("extension.settings")(function* (
  input: z.infer<typeof extensionSettingsDef.inputSchema>,
): Effect.fn.Return<
  z.infer<typeof extensionSettingsDef.outputSchema>,
  DomainError,
  KbIndexService
> {
  const index = yield* KbIndexService;
  const nodeIds = index.getNode(SYSTEM_IDS.extensionsRoot)?.children ?? [];
  const named =
    input.name === undefined ? nodeIds : nodeIds.filter((id) => extensionNameOf(id) === input.name);
  if (input.name !== undefined && named.length === 0) {
    return yield* domainError("not_found", `no extension named ${input.name}`, {
      name: input.name,
    });
  }
  const nodes = [...index.allNodes()];
  const nodeOf = (id: string) => index.getNode(id);
  const extensions = named.flatMap((nodeId) => {
    const name = extensionNameOf(nodeId);
    const node = index.getNode(nodeId);
    if (name === undefined || node === undefined) return [];
    const settings = settingsOf(nodes, nodeOf, nodeId).map((setting) => ({
      ...setting,
      options: [...setting.options],
      values: [...(node.props[setting.field] ?? [])],
    }));
    return input.name === undefined && settings.length === 0
      ? []
      : [{ name, label: node.text, node: nodeId, settings }];
  });
  return { extensions };
});
