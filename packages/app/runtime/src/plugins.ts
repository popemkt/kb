import { bundledPlugin, type LoadedExtension } from "@kb/contracts";
import { routinesExtension, routinesRegistryPlugin } from "@kb/routines";
import { locationEntries } from "@kb/locations";
import { tagsPlugin } from "@kb/tags";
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
import type { RegisteredAction } from "@kb/operations";
import { labPlugin } from "@kb/lab";
import { locationsPlugin } from "@kb/locations-fs";
import { ontologiesServerPlugin } from "@kb/ontologies";
import { outlinePlugin } from "@kb/outline";
import { themesPlugin } from "@kb/themes";
import { transistorPlugin } from "@kb/transistor";
import { yorhaPlugin } from "@kb/yorha";
import { zzzPlugin } from "@kb/zzz";

/** The host installs these actions and their approval guards in the root namespace. */
export const callerActions: readonly RegisteredAction[] = [
  ...lockPageActions,
  ...lockServerActions,
];
export const callerGuards = [...lockApprovalGuards];

export const plugins: readonly Plugin[] = [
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
  tagsPlugin,
];

/** The locations family's graph projection, selected at the server composition root. */
export function registeredLocationPaths(nodes: readonly KbNode[]): readonly string[] {
  return locationEntries(nodes).flatMap((entry) => entry.paths);
}

/** Registry work of hosted families shares their switch. Their catalog rows belong to the host. */
export const hostedRegistryEntries: readonly LoadedExtension[] = [
  {
    declaration: routinesExtension,
    entry: bundledPlugin(routinesExtension, routinesRegistryPlugin),
    source: "bundled",
    origin: { kind: "bundled" },
  },
];
