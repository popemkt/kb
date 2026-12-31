import type { TagRules } from "@kb/model";
import { Effect } from "effect";
import type { FileSystem } from "effect/FileSystem";
import { z } from "zod";
import {
  ActionPoint,
  type KbCtx,
  extensionNamespace,
  provideAction,
  type ExtensionAction,
  type GraphWrites,
  familyTags,
} from "@kb/contracts";
import { canvasExtension, canvasPlugin } from "@kb/canvas";
import { definePlugin } from "@kb/plugin";
import { canvasCapabilities } from "./capabilities.ts";
import { canvasCameraMigrate } from "./camera-migrate.ts";
import { canvasDiagram } from "./diagram.ts";
import { canvasExport } from "./export.ts";
import { IMPORT_VERB } from "./import.ts";
import { RUN_VERB } from "./run.ts";
import { LintDiffSchema } from "./lints.ts";
import { CANVAS_VERBS } from "./verbs.ts";
import {
  CanvasTxError,
  commitCanvasEffect,
  parseDocEffect,
  withPropEdits,
  type CanvasFail,
} from "./write.ts";

/**
 * Bundled canvas extension: atomic canvas JSON + relationship prop writes,
 * and the relational verbs an agent edits a canvas with (`verbs.ts`).
 *
 * `ext.canvas.tx.apply` commits one jsonl rewrite that (1) sets
 * `sys.f.canvas` on the canvas node and optionally (2) set/unset props on a
 * source node (native edge bind/unbind). Validation failures throw before
 * persist — nothing is written.
 *
 * Handler is Effect-native (`effect`) — no Promise nest under registry.
 */

const PropInputSchema = z.object({
  field: z.string(),
  value: z.union([
    z.object({ t: z.literal("str"), v: z.string() }),
    z.object({ t: z.literal("num"), v: z.number() }),
    z.object({ t: z.literal("bool"), v: z.boolean() }),
    z.object({ t: z.literal("date"), v: z.string() }),
    z.object({ t: z.literal("ref"), v: z.string() }),
  ]),
});

const applyInput = z.object({
  /** Canvas-tagged node that owns the JSON Canvas document. */
  canvasId: z.string(),
  /** Full document after the client-side patch (object or JSON string). */
  doc: z.union([z.string(), z.record(z.string(), z.unknown())]),
  /** Optional relationship mutations applied atomically with the doc write. */
  propTargetId: z.string().optional(),
  setProps: z.array(PropInputSchema).optional(),
  unsetProps: z.array(z.object({ field: z.string(), value: z.unknown().optional() })).optional(),
});

const applyOutput = z.object({
  canvasId: z.string(),
  doc: z.string(),
  propTargetId: z.string().optional(),
  lints: LintDiffSchema,
});

export const canvasTxApplyEffect = Effect.fn("ext.canvas.tx.apply")(function* (
  input: z.infer<typeof applyInput>,
): Effect.fn.Return<z.infer<typeof applyOutput>, CanvasFail, KbCtx | GraphWrites | FileSystem> {
  const doc = yield* parseDocEffect(input.doc, input.canvasId);
  const hasPropOps =
    (input.setProps !== undefined && input.setProps.length > 0) ||
    (input.unsetProps !== undefined && input.unsetProps.length > 0);
  const target = input.propTargetId;
  if (hasPropOps && (target === undefined || target === "")) {
    return yield* Effect.fail(
      new CanvasTxError("propTargetId required when setProps/unsetProps provided"),
    );
  }
  const edits = { setProps: input.setProps, unsetProps: input.unsetProps };
  // GAP [[01M7YE61HDBDA0TRFCYBPRYE4W]] the document is the caller's, written whole.
  const written = yield* commitCanvasEffect(input.canvasId, (stored) =>
    Effect.succeed({
      doc,
      ...(hasPropOps && target !== undefined
        ? { also: (at: string, rules: TagRules) => withPropEdits(stored, target, edits, at, rules) }
        : {}),
    }),
  );
  return {
    canvasId: input.canvasId,
    doc: written.doc,
    ...(hasPropOps ? { propTargetId: target } : {}),
    lints: written.lints,
  };
});

const actions: ExtensionAction[] = [
  {
    id: "tx.apply",
    title: "Apply canvas transaction",
    description:
      "Atomically write a canvas JSON document and optional relationship prop set/unset. " +
      "Items may carry z (height of their base above the floor, the canvas plane; absent is 0) and depth " +
      "(how far they rise from it; absent is flat), and a shape item's shape is rect, ellipse, diamond, " +
      "sphere or cone. Any item may carry style { fill, dash, size, font, align, valign, opacity } " +
      "(a look absent is its kind's default) and a color (a JSON Canvas preset 1–6, a palette name " +
      "blue, pink or grey, or a hex). How a canvas is looked at is not the document's: it is its " +
      "view node's setting (see DESIGN.md, Canvas documents, Camera). " +
      "Answers the lints the write made and cleared. To place, lay out, connect, group or promote " +
      "items by relation rather than by coordinates, use the ext.canvas verbs",
    mode: { kind: "write" },
    // Its canvas, and the node its prop ops write.
    targets: ["canvasId", "propTargetId"],
    inputSchema: applyInput,
    outputSchema: applyOutput,
    effect: canvasTxApplyEffect,
  },
  ...CANVAS_VERBS,
  canvasExport,
  IMPORT_VERB,
  RUN_VERB,
  canvasDiagram,
  canvasCameraMigrate,
];

/**
 * The canvas family's server entry, named by the family's declaration: its
 * actions, with the family's shared plugin (its views) loaded as a child, as
 * the page's entry loads it beside the surfaces.
 */
export const canvasServerPlugin = definePlugin({
  name: canvasExtension.name,
  tags: familyTags(canvasExtension),
  namespace: extensionNamespace(canvasExtension.name),
  apply: (ctx) =>
    Effect.all(
      [
        Effect.forEach(actions, (action) => ctx.contribute(ActionPoint, provideAction(action)), {
          discard: true,
        }),
        ctx.plugin(canvasPlugin()),
        Effect.forEach(canvasCapabilities, (plugin) => ctx.plugin(plugin), { discard: true }),
      ],
      { discard: true },
    ),
});
