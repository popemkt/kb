/**
 * The atlas family's declaration and its shared plugin (DESIGN.md →
 * Extension families). It only reads: every point it shows is one a kernel
 * holds, so switching it off takes nothing else away. Optional and on by
 * default: what kb can be extended with is part of what kb shows of itself.
 */
import { declarationPlugin, defineExtension, viewDef } from "@kb/contracts";
import type { Plugin } from "@kb/plugin";
import { AtlasView } from "./view.ts";

export const atlasExtension = defineExtension({
  name: "atlas",
  label: "Atlas",
  manifest: { description: "Every place a plugin can add to this kb, drawn on the running app." },
  tags: ["atlas"],
  optional: { byDefault: "on" },
  views: [viewDef(AtlasView)],
});

export function atlasPlugin(): Plugin {
  return declarationPlugin(atlasExtension);
}
