import { locationEntries } from "@kb/locations";
import { daysRegistryPlugin } from "@kb/days";
import type { KbNode } from "@kb/model";
/**
 * The server's entries for the bundled families (DESIGN.md → Extension
 * families). Which families are bundled, and in what order, is
 * `BUNDLED_FAMILIES` in `@kb/bundled`; this file only says which plugin the
 * server loads for each, matched by the name every entry takes from its
 * declaration. It is the server's composition root for extensions, the one
 * file of this package that may import an extension package
 * (`EXTENSION_ROOTS` in `harness/src/constraints.ts`), and the registry
 * loads each one the store has on.
 *
 * The `extensionContract` suite (`@kb/test-kit`) runs over the resolved
 * list, so a family that joins it is held to the same promises as the rest.
 */
import { BUNDLED_FAMILIES } from "@kb/bundled";
import { bundledPlugin, type ExtensionDeclaration, type ExtensionEntry } from "@kb/contracts";
import type { Plugin } from "@kb/plugin";
import { backdropsPlugin } from "@kb/backdrops";
import { chartServerPlugin } from "@kb/chart-vega";
import { codePlugin } from "@kb/code";
import { collectionsPlugin } from "@kb/collections";
import { canvasServerPlugin } from "@kb/ext-canvas";
import { checkPlugin } from "@kb/ext-check";
import { docsPlugin } from "@kb/ext-docs";
import { galleryServerPlugin } from "@kb/gallery-net";
import { governancePlugin } from "@kb/governance";
import { graphServerPlugin } from "@kb/graph";
import { atlasPlugin } from "@kb/atlas";
import { locksPlugin, lockPageActions, lockServerActions, lockApprovalGuards } from "@kb/locks";
import { removeApproval, deleteApproval, type RegisteredAction } from "@kb/operations";
import { labPlugin } from "@kb/lab";
import { locationsPlugin } from "@kb/locations-fs";
import { ontologiesServerPlugin } from "@kb/ontologies";
import { outlinePlugin } from "@kb/outline";
import { themesPlugin } from "@kb/themes";
import { transistorPlugin } from "@kb/transistor";
import { yorhaPlugin } from "@kb/yorha";
import { zzzPlugin } from "@kb/zzz";

/**
 * Each declaration paired with the entry of the same name, in the
 * declarations' order: the one rule a family's server entry is matched to
 * its declaration by, bundled or a repository extension's. A family with no
 * entry, or an entry that names no family, throws: for the bundled list a
 * bundling defect no store can repair, for a repository module a refusal.
 */
export function serverEntriesFor(
  declarations: readonly ExtensionDeclaration[],
  entries: readonly Plugin[],
): readonly ExtensionEntry[] {
  const unmatched = new Map(entries.map((entry) => [entry.name, entry]));
  const paired = declarations.map((declaration) => {
    const entry = unmatched.get(declaration.name);
    if (entry === undefined) {
      throw new Error(`family ${declaration.name} has no server entry`);
    }
    unmatched.delete(declaration.name);
    return { declaration, entry };
  });
  if (unmatched.size > 0) {
    throw new Error(`server entries ${[...unmatched.keys()].join(", ")} name no family`);
  }
  return paired;
}

/** The host installs these actions and their approval guards in the root namespace. */
export const callerActions: readonly RegisteredAction[] = [
  ...lockPageActions,
  ...lockServerActions,
];
export const rootGuards = [...lockApprovalGuards, removeApproval, deleteApproval];

export const BUNDLED_EXTENSIONS: readonly ExtensionEntry[] = serverEntriesFor(BUNDLED_FAMILIES, [
  governancePlugin,
  locksPlugin,
  outlinePlugin(),
  ontologiesServerPlugin,
  collectionsPlugin(),
  graphServerPlugin(),
  docsPlugin,
  canvasServerPlugin,
  labPlugin(),
  atlasPlugin(),
  checkPlugin,
  codePlugin(),
  chartServerPlugin,
  locationsPlugin,
  backdropsPlugin(),
  themesPlugin(),
  zzzPlugin(),
  transistorPlugin(),
  yorhaPlugin(),
  galleryServerPlugin(),
  daysRegistryPlugin(),
]).map(({ declaration, entry }) => ({ declaration, entry: bundledPlugin(declaration, entry) }));

/** The locations family's graph projection, selected at the server composition root. */
export function registeredLocationPaths(nodes: readonly KbNode[]): readonly string[] {
  return locationEntries(nodes).flatMap((entry) => entry.paths);
}
