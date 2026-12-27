/**
 * `kb.manifest` — the registry's own listing, as an action.
 *
 * Listing the actions is something every surface offers, so it is an action
 * like the rest rather than a tool one surface hand-writes: MCP serves it as
 * `kb_manifest`, HTTP and the CLI invoke it by id. It reads the
 * {@link ActionCatalog} the invoke tip provides, so the listing is always the
 * registry the call runs in.
 *
 * Beside the actions it lists the view catalog (the {@link ViewCatalog} the
 * invoke tip provides): every view the loaded plugins provide, with its
 * settings as JSON Schema, which is what an agent needs to write a view node
 * (`view.propose`). The page derives its own catalog from this list.
 *
 * And it lists the extensions the host composes (the {@link ExtensionCatalog}):
 * every bundled family, on or off, then what the host loaded beside them. The
 * page loads the browser entry of each one reported enabled, and none other.
 *
 * It lists every action, and says of each what is decided about the caller's
 * own call to it (`decision`): the core approval invariant and matching policy
 * guards, through `guardBefore`. That is what each
 * surface lists from (`listingOf`), so a surface and the invoke core cannot
 * disagree.
 *
 * Each action's input and output as JSON Schema are for a caller that writes
 * calls (MCP's tools, a program). They are two thirds of the listing, so a
 * caller that only asks what it may call, as the page does at every load,
 * leaves them out (`schemas: false`).
 */
import { Effect } from "effect";
import { z } from "zod";
import {
  ActionCatalog,
  CAPTURE_CONTRACT,
  CAPTURE_SUBMIT,
  CaptureVersion,
  CurrentCall,
  CurrentInterception,
  CodeTrust,
  DecidedEntrySchema,
  ExtensionCatalog,
  ExtensionRowSchema,
  KbCtx,
  ViewCatalog,
  type ActionDefinition,
} from "@kb/contracts";
import type { DomainError } from "@kb/model";
import { familyOfSource } from "./acting-family.ts";
import { guardBefore } from "./interception.ts";

/** One view of the catalog on the wire: `@kb/views`' `ViewCatalogEntry`. */
const ViewCatalogEntrySchema = z.object({
  id: z.string(),
  option: z.string(),
  label: z.string(),
  family: z.string().optional(),
  settings: z.unknown(),
  defaults: z.unknown().optional(),
});

export const kbManifestDef = {
  id: "kb.manifest",
  title: "KB action manifest",
  description:
    "Return the full kb action registry manifest, with what is decided about your own call to each action (allow, ask for approval, deny), the view catalog (every view type with its settings as JSON Schema), and the extensions the host composes, each with whether it is loaded",
  mode: { kind: "read" } as const,
  callers: ["person", "program", "capture-device", "capture-pairing"],
  callerOutput: {
    "capture-device": CaptureVersion,
    "capture-pairing": CaptureVersion,
  },
  inputSchema: z.object({
    schemas: z
      .boolean()
      .optional()
      .describe(
        "false leaves out each action's inputSchema and outputSchema, for a caller that only asks what it may call; they are listed otherwise",
      ),
  }),
  outputSchema: z.object({
    root: z.string().optional(),
    ...CaptureVersion.shape,
    trusted: z.array(z.string()).optional(),
    actions: z.array(DecidedEntrySchema),
    views: z.array(ViewCatalogEntrySchema),
    extensions: z.array(ExtensionRowSchema),
  }),
} satisfies ActionDefinition;

export const kbManifestEffect = Effect.fn("kb.manifest")(function* ({
  schemas = true,
}: z.infer<typeof kbManifestDef.inputSchema>): Effect.fn.Return<
  z.infer<typeof kbManifestDef.outputSchema>,
  DomainError,
  ActionCatalog | ExtensionCatalog | KbCtx | ViewCatalog | CodeTrust
> {
  const ctx = yield* KbCtx;
  // What it decides is about the call it answers, and the invoke core runs every handler in one.
  const call = yield* CurrentCall;
  if (call === null) return yield* Effect.die("kb.manifest runs only as an action's handler");
  const interception = yield* CurrentInterception;
  const actions = yield* Effect.forEach((yield* ActionCatalog)(), (entry) => {
    const { source, ...listed } = entry;
    const family = familyOfSource(source ?? "core");
    return guardBefore(interception, {
      ctx,
      invocation: { ...call.invocation, id: listed.id, input: undefined },
      action: listed,
      family,
      within: call.within,
      phase: "list",
    }).pipe(
      Effect.map(({ decision }) => ({
        ...listed,
        ...(schemas ? {} : { inputSchema: undefined, outputSchema: undefined }),
        decision,
      })),
    );
  });
  return {
    root: ctx.root,
    ...(actions.some(({ id }) => id === CAPTURE_SUBMIT)
      ? { captureContract: CAPTURE_CONTRACT }
      : {}),
    trusted: (yield* (yield* CodeTrust).records).map(({ digest }) => digest),
    actions,
    views: [...(yield* ViewCatalog).entries()],
    extensions: [...(yield* ExtensionCatalog)],
  };
});
