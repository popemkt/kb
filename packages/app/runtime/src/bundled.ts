import { plugins } from "./plugins.ts";
import { BUNDLED_FAMILIES } from "@kb/bundled";
import { bundledPlugin, type ExtensionDeclaration, type ExtensionEntry } from "@kb/contracts";
import type { Plugin } from "@kb/plugin";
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

export const BUNDLED_EXTENSIONS: readonly ExtensionEntry[] = serverEntriesFor(
  BUNDLED_FAMILIES,
  plugins,
).map(({ declaration, entry }) => ({ declaration, entry: bundledPlugin(declaration, entry) }));
