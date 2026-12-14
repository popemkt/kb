/**
 * A plugin context's authority (`contextAuthority`): what a host reads to
 * answer the plugin that context belongs to, such as the secrets its
 * manifest declares. It is the authority of the live plugin a kernel handed
 * the context to, and nothing once that plugin is unloaded or for a context
 * no kernel made.
 */
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import {
  bindPluginAuthority,
  contextAuthority,
  definePlugin,
  KERNEL_HOSTS,
  makeKernel,
  type PluginContext,
} from "../src/index.ts";

const run = Effect.runSync;
const DIGEST = `sha256:${"a".repeat(64)}`;

/** An extension that keeps the context its kernel handed it. */
function keeping(kept: PluginContext[]) {
  return bindPluginAuthority(
    definePlugin({
      name: "keeper",
      apply: (ctx) =>
        Effect.sync(() => {
          kept.push(ctx);
        }),
    }),
    {
      source: "extension",
      pointNamespace: "ext.keeper",
      digest: DIGEST,
      replacements: [],
      defaults: [],
      secrets: [{ name: "fx", ref: "env:KB_FX" }],
    },
  );
}

for (const host of KERNEL_HOSTS) {
  describe(`${host} context authority`, () => {
    test("is the live plugin's, and none once it is unloaded", () => {
      const kernel = makeKernel({ host });
      const kept: PluginContext[] = [];
      run(kernel.load(keeping(kept)));
      const [ctx] = kept;
      if (ctx === undefined) throw new Error("apply kept no context");
      expect(contextAuthority(ctx)?.secrets).toEqual([{ name: "fx", ref: "env:KB_FX" }]);
      run(kernel.unload("keeper"));
      expect(contextAuthority(ctx)).toBeUndefined();
      run(kernel.load(keeping(kept)));
      // The new activation's context answers; the one the old activation kept does not.
      expect(contextAuthority(ctx)).toBeUndefined();
      expect(contextAuthority(kept[1] ?? ctx)?.secrets).toHaveLength(1);
      run(kernel.shutdown);
      expect(contextAuthority(kept[1] ?? ctx)).toBeUndefined();
    });

    test("is none for a context no kernel made, a copy of a live one included", () => {
      const kernel = makeKernel({ host });
      const kept: PluginContext[] = [];
      run(kernel.load(keeping(kept)));
      const [ctx] = kept;
      if (ctx === undefined) throw new Error("apply kept no context");
      expect(contextAuthority({ ...ctx })).toBeUndefined();
      run(kernel.shutdown);
    });
  });
}
