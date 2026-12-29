/**
 * What a repository extension's contributions are held to (DESIGN.md → Point
 * specifications): for each point it reaches, the members the point's
 * readers use. The compiler holds kb's own contributions to the same types,
 * so these are the authority of code it never read
 * (`PluginAuthority.pointContracts`), and nothing kb ships is asked them.
 */
import { Predicate } from "effect";
import type { StandardSchemaV1 } from "effect/StandardSchema";
import { z } from "zod";
import { isActionSchema, type ActionSchema } from "@kb/model";
import type { PluginAuthority } from "@kb/plugin";
import { ActionModeSchema, CallerKindSchema } from "./actions.ts";
import { ChannelPoint, type Channel } from "./channel.ts";
import { ContextReferencePoint, type ContextReference } from "./context.ts";
import { ActionPoint, TemplatePoint, type ActionContribution } from "./extension.ts";
import {
  ActionGuardPoint,
  ActionInterceptorPoint,
  type ActionGuard,
  type ActionInterceptor,
} from "./interception.ts";
import { MigrationPoint, type ExtensionMigration } from "./migration.ts";
import { ViewKeyPoint, type ViewDef } from "./view-catalog.ts";

type PointContracts = NonNullable<PluginAuthority["pointContracts"]>;

/** A schema for each member a `C` has, optional ones too, so one added to the type is asked about here. */
type Members<C> = { readonly [Member in keyof C]-?: z.ZodType };

/** An object with the members of a `C`; what it has beyond them is its own. */
const having = <C>(members: Members<C>) => z.looseObject(members);

/** The contract that takes the very object contributed, not a copy: a view's key is compared by identity. */
const held = (schema: z.ZodType): StandardSchemaV1 => ({
  "~standard": {
    version: 1,
    vendor: "kb",
    validate: (contribution) => {
      const { error } = schema.safeParse(contribution);
      return error === undefined ? { value: contribution } : { issues: error.issues };
    },
  },
});

function contracts(): PointContracts {
  // All a contract can say of a function is that it is one.
  const fn = z.custom(Predicate.isFunction, "expected a function");
  const actionSchema = z.custom<ActionSchema>(
    isActionSchema,
    "expected a schema: zod's, or any Standard Schema",
  );
  const action = having<ActionContribution>({
    title: z.string(),
    description: z.string(),
    mode: ActionModeSchema,
    callers: z.array(CallerKindSchema).optional(),
    callerOutput: z.partialRecord(CallerKindSchema, actionSchema).optional(),
    requestEnvelope: z.literal("input-only").optional(),
    batchOf: z.array(z.string()).optional(),
    targets: z.array(z.string()).optional(),
    context: z.record(z.string(), z.string()).optional(),
    mints: z.string().optional(),
    places: z.string().optional(),
    inputSchema: actionSchema,
    outputSchema: actionSchema,
    effect: fn.optional(),
    handler: fn.optional(),
  }).refine(
    ({ effect, handler }) => effect !== undefined || handler !== undefined,
    "expected an effect or a handler",
  );
  const view = having<ViewDef<unknown>>({
    key: z.looseObject(
      { kind: z.literal("view"), id: z.string(), label: z.string() },
      "expected a view's key, which viewKey(…) makes",
    ),
    text: fn.optional(),
  });
  const guard = having<ActionGuard>({
    match: z.string(),
    before: fn.optional(),
    commit: fn.optional(),
  });
  const interceptor = having<ActionInterceptor>({
    match: z.string(),
    input: fn.optional(),
    output: fn.optional(),
  });
  // `check` is asked apart: as a key here it would count as this file naming the check family.
  const migration = having<Omit<ExtensionMigration, "check">>({
    id: z.string(),
    title: z.string(),
    description: z.string().optional(),
    run: fn,
  }).refine(
    (given) => given.check === undefined || Predicate.isFunction(given.check),
    "expected its check to be a function",
  );
  const reference = having<ContextReference>({ description: z.string(), resolve: fn });
  const channel = having<Channel>({ receive: fn, drop: fn });
  // GAP [[01MAP57GS7JYRPC9187KXGKAY0]] a `ui.*` point but colour tokens' and value kinds' has no contract, so a malformed contribution to one is found where it is used
  return [
    { point: ActionPoint, contract: held(action) },
    { point: TemplatePoint, contract: held(fn) },
    { point: ViewKeyPoint, contract: held(view) },
    { point: ActionGuardPoint, contract: held(guard) },
    { point: ActionInterceptorPoint, contract: held(interceptor) },
    { point: MigrationPoint, contract: held(migration) },
    { point: ContextReferencePoint, contract: held(reference) },
    { point: ChannelPoint, contract: held(channel) },
  ];
}

let made: PointContracts | undefined;

/** Those contracts, made when a process decodes its first extension: a root with none makes none. */
export function extensionContracts(): PointContracts {
  return (made ??= contracts());
}
