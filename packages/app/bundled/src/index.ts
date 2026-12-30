/**
 * What kb bundles, as data both hosts read: the declarations of core and of
 * every bundled family, and the seed they fold to (DESIGN.md → Extension
 * families → the seed is the bundled fold).
 *
 * This is the one list of kb's families. Which of them a host composes
 * itself is read from each declaration (its host part), not listed. The
 * server's registry pairs
 * each declaration here with its server entry (`runtime/src/bundled.ts`),
 * and fails at load on a family with no entry or an entry with no family,
 * so the two hosts cannot disagree on what is bundled. It is a composition
 * root (`EXTENSION_ROOTS`) that loads nothing: it reads each family's shared
 * package for its declaration only.
 *
 * It is `scope:shared` because the page reads the same fold as the server:
 * the offline graph and the UI's fixtures are seeded from it. So a bundled
 * family declares itself in its shared package, never its server one.
 */
import { routinesExtension } from "@kb/routines";
import { agentExtension } from "@kb/agent";
import { atlasExtension } from "@kb/atlas";
import { backdropsExtension } from "@kb/backdrops";
import { canvasExtension } from "@kb/canvas";
import { chartExtension } from "@kb/chart";
import { collectionsExtension } from "@kb/collections";
import { checkExtension } from "@kb/check";
import { codeExtension } from "@kb/code";
import {
  hostCapabilities,
  type IsomorphicActionEnv,
  type ExtensionDeclaration,
} from "@kb/contracts";
import { docsExtension } from "@kb/docs";
import { galleryExtension } from "@kb/gallery";
import { governanceExtension } from "@kb/governance";
import { graphExtension } from "@kb/graph";
import {
  LOCK_IDS,
  LOCK_PEOPLE,
  declaredLocksOf,
  placedLocksOf,
  lockPageActions,
  locksExtension,
} from "@kb/locks";
import { labExtension } from "@kb/lab";
import { daysExtension } from "@kb/days";
import { locationsExtension } from "@kb/locations";
import { extensionNodeId, type KbNode, type NodeId } from "@kb/model";
import { foldSeed, type FoldedSeed } from "@kb/seed";
import { TextFormats } from "@kb/outline-paste";
import {
  graphRulesOf,
  coreExtension,
  isomorphicActionsFor,
  type RegisteredAction,
} from "@kb/operations";
import { ontologiesExtension } from "@kb/ontologies";
import { COPY_FORMAT_OPTIONS, outlineExtension } from "@kb/outline";
import { themesExtension } from "@kb/themes";
import { transistorExtension } from "@kb/transistor";
import { yorhaExtension } from "@kb/yorha";
import { zzzExtension } from "@kb/zzz";
import { derivedWith, type DerivedRef, type DerivedSources } from "@kb/query";

/**
 * Every family kb's build declares, in order. The order is data a fresh
 * store keeps: it orders the families' view types under `sys.views`. The
 * scope views have always preceded the shell's.
 */
const INCLUDED: readonly ExtensionDeclaration[] = [
  ontologiesExtension,
  coreExtension,
  governanceExtension,
  outlineExtension,
  collectionsExtension,
  graphExtension,
  docsExtension,
  canvasExtension,
  labExtension,
  checkExtension,
  codeExtension,
  chartExtension,
  locationsExtension,
  backdropsExtension,
  themesExtension,
  zzzExtension,
  transistorExtension,
  yorhaExtension,
  galleryExtension,
  daysExtension,
  atlasExtension,
  locksExtension,
  agentExtension,
  routinesExtension,
];

// Only a build with the Copy as… field files options under it. Each format
// belongs to the declaration that supplied it, including while switched off.
export const BUNDLED_DECLARATIONS: readonly ExtensionDeclaration[] = INCLUDED.map((family) => {
  if (!family.textFormats || !INCLUDED.includes(outlineExtension)) return family;
  return {
    ...family,
    declaredOptions: [
      ...(family.declaredOptions ?? []),
      { kind: COPY_FORMAT_OPTIONS, options: family.textFormats },
    ],
  };
});

/** The families the registry loads, in order: each one whose declaration has no host part. */
export const BUNDLED_FAMILIES: readonly ExtensionDeclaration[] = BUNDLED_DECLARATIONS.filter(
  (family) => family !== coreExtension && family.host === undefined,
);

/**
 * The families a host composes beside the registry rather than in it: each
 * one whose declaration has a host part (`ExtensionDeclaration.host`), which
 * `kb ui` alone hosts (`cli/src/host-plugins.ts`, whose test holds it to
 * this list). Their code is that host's, but their seed is the fold's, so
 * every store holds the nodes their settings are written with, whichever
 * process opens it.
 */
export const HOSTED_FAMILIES: readonly ExtensionDeclaration[] = BUNDLED_DECLARATIONS.filter(
  (family) => family.host !== undefined,
);

/** Bind the same text formats to local and server actions before any family is loaded. */
export const BUNDLED_TEXT_FORMATS = new TextFormats(BUNDLED_DECLARATIONS);

/** Undo compares the entries and replays the personal change through the family’s actions. */
export const lockRecords = {
  ids: LOCK_IDS,
  people: LOCK_PEOPLE,
  placed: placedLocksOf,
  declared: declaredLocksOf,
};
/** Actions the page can run over its local store, with the same owners as on the server. */
export const pageActions: ReadonlyMap<string, RegisteredAction<IsomorphicActionEnv>> = new Map(
  [...isomorphicActionsFor(BUNDLED_TEXT_FORMATS), ...lockPageActions].map(
    (action) => [action.def.id, action] as const,
  ),
);
export const BUNDLED_RULES = graphRulesOf(BUNDLED_DECLARATIONS);
export { BUNDLED_CARRIERS } from "./carriers.ts";
export { BUNDLED_MARKETPLACES } from "./marketplace/index.ts";

/** The role catalog both hosts admit against, derived from the same declarations as the seed. */
export const BUNDLED_CAPABILITIES = hostCapabilities(BUNDLED_DECLARATIONS);

/**
 * The seed a store is opened with: the bundled declarations folded in order.
 * Pure data — it opens nothing and no registry is consulted, so every surface
 * seeds the same nodes whatever it loads. Stamped at `at`, else now.
 */
export function bundledSeed(at?: string): KbNode[] {
  return foldSeed(BUNDLED_DECLARATIONS, at).nodes;
}

/**
 * That fold whole, as opening a store reads it: the seed nodes and the
 * retirement rows applied before them (`ensureSystemSeed`).
 */
export function bundledFold(at?: string): FoldedSeed {
  return foldSeed(BUNDLED_DECLARATIONS, at);
}

/**
 * Who owns each node of that seed: the name of the declaration whose seed
 * holds its id (DESIGN.md → Extension families → ownership). The same fold
 * read the other way, so it cannot name a node the seed does not hold.
 */
export function bundledOwners(): ReadonlyMap<NodeId, string> {
  return foldSeed(BUNDLED_DECLARATIONS).owners;
}

/**
 * What an index over `declarations` derives its refs from, read
 * from their `fold` (`foldSeed` of the same declarations, which a caller
 * opening a store has already made): the core ones, with the reference
 * relation also fed by each field a declaration says carries references
 * (`refCarriers`), and each node the fold seeds owned by its declaration's
 * node under `sys.extensions` (`:node/owner`). Pure data, like the fold.
 */
function derivedSourcesOf(
  declarations: readonly ExtensionDeclaration[],
  { owners }: Pick<FoldedSeed, "owners">,
): DerivedSources {
  return {
    carriers: declarations.flatMap((declaration) => declaration.refCarriers ?? []),
    owners: new Map([...owners].map(([id, owner]) => [id, extensionNodeId(owner)] as const)),
  };
}

/** The derived ref attributes an index over `declarations` builds ({@link derivedSourcesOf}). */
export function derivedOf(...sources: Parameters<typeof derivedSourcesOf>): readonly DerivedRef[] {
  return derivedWith(derivedSourcesOf(...sources));
}

/**
 * What the bundled fold alone derives refs from, which the page and
 * the client build their index with. The server's index derives from the
 * root's fold (`derivedOf`), whose repository extensions add owners and
 * `refCarriers`, so on a root that has any, References and ownership differ
 * between the hosts.
 */
// GAP [[01M549TK1WP4E6T4QHNDRSDYQA]] the page and client derive refs and ownership from the bundled fold only
export function bundledSources(): DerivedSources {
  return derivedSourcesOf(BUNDLED_DECLARATIONS, bundledFold());
}

/** The derived ref attributes of {@link bundledSources}. */
export function bundledDerived(): readonly DerivedRef[] {
  return derivedWith(bundledSources());
}
