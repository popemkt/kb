/**
 * What a repository extension's module exported, decoded once: the
 * declaration and the server entry a bundled family has (DESIGN.md → Core
 * boundary & extensions). A bundled family's two come from the build; a
 * repository extension's from trusted bytes in the root, so they are
 * checked as far as a runtime check can see. A declaration's data is
 * checkable, and checked; its functions (a seed, a view's text) and the
 * entry's `apply` are code whose signature no runtime check can observe,
 * so they are declared by the surface's types and held by the extension
 * contract, as a bundled family's are.
 */
import { Predicate, Result, Schema } from "effect";
import {
  declarationPlugin,
  extensionContracts,
  extensionNamespace,
  MANIFEST_SUFFIX,
  PointNamesSchema,
  manifestAuthority,
  type ExtensionDeclaration,
  type ExtensionEntry,
  type ExtensionManifest,
  type ValidationCheck,
} from "@kb/contracts";
import { KbNodeSchema, KnobSchema, knobSchemaError } from "@kb/model";
import { EXTENSION_NAME_PATTERN, bindPluginAuthority, isPlugin, type Plugin } from "@kb/plugin";

/** One line, for a warning the loader prints per module: a `Schema` issue is an indented tree. */
function oneLine(message: string): string {
  return [...new Set(message.split("\n").map((line) => line.trim()))]
    .filter((line) => line.length > 0)
    .join(" ");
}

/**
 * A view as its family declares it: the key that names it, and its text,
 * one function that answers both halves (`ViewDef.text`). Unchecked, one
 * written as the `{ body, figure }` it used to be would load and then fail
 * each time the view is drawn.
 */
const DeclaredView = Schema.Struct({
  key: Schema.Struct({ id: Schema.String }),
  text: Schema.optional(Schema.Unknown),
}).pipe(
  Schema.check(
    Schema.makeFilter(({ key, text }) =>
      text === undefined || Predicate.isFunction(text)
        ? undefined
        : `its view ${key.id} must say its text with one function, text: (ctx, params, host) => ({ body, figure })`,
    ),
  ),
);

/** How a family's fields carry references: the graph reads every value of every node through it. */
const DeclaredCarrier = Schema.Struct({
  field: Schema.optional(Schema.String),
  refsOf: Schema.declare(Predicate.isFunction, { expected: "a function" }),
  writes: Schema.optional(
    Schema.Union([Schema.Literal("id"), Schema.Struct({ key: Schema.String })]),
  ),
});

/** The data a declaration must carry; the rest of `ExtensionDeclaration` is read as written. */
const DeclarationData = Schema.Struct({
  name: Schema.String.pipe(
    Schema.check(
      Schema.makeFilter((name: string) =>
        EXTENSION_NAME_PATTERN.test(name) ? undefined : `must match ${EXTENSION_NAME_PATTERN}`,
      ),
    ),
  ),
  label: Schema.String,
  tags: Schema.optional(Schema.Array(Schema.String)),
  refCarriers: Schema.optional(Schema.Array(DeclaredCarrier)),
  views: Schema.optional(Schema.Array(DeclaredView)),
  optional: Schema.optional(Schema.Struct({ byDefault: Schema.Literals(["on", "off"]) })),
  declaredOptions: Schema.optional(
    Schema.Array(
      Schema.Struct({
        kind: Schema.Struct({ field: Schema.String, prefix: Schema.String }),
        options: Schema.Array(
          Schema.Struct({
            id: Schema.String,
            label: Schema.String,
            knobs: Schema.optional(Schema.Array(KnobSchema)),
          }),
        ),
      }),
    ),
  ),
});

const decodeGraph = Schema.decodeUnknownResult(
  Schema.UndefinedOr(
    Schema.Struct({
      check: Schema.Struct({
        kind: Schema.Literal("validation"),
        decide: Schema.declare(
          (value): value is ValidationCheck["decide"] => typeof value === "function",
        ),
      }),
    }),
  ),
  { onExcessProperty: "error" },
);

const decodeDeclarationData = Schema.decodeUnknownResult(DeclarationData);

/** What a seed returns, checked as a store checks what it loads: the fold writes it to the store. */
const decodeSeedNodes = Schema.decodeUnknownSync(Schema.Array(KbNodeSchema));

/** Why `value` is not a declaration, or null. */
function declarationIssue(value: unknown): string | null {
  const data = decodeDeclarationData(value);
  return Result.isFailure(data) ? oneLine(data.failure.message) : null;
}

function isDeclaration(value: unknown): value is ExtensionDeclaration {
  return declarationIssue(value) === null;
}

/**
 * Why a repository extension may not declare its options, or null: each is
 * named in its own namespace (`<name>.<local id>`), so it can answer to no
 * other family's option, and each knob schema is one the panel can draw and
 * the fold derive fields for (`knobSchemaError`).
 */
function declaredOptionsIssue(declaration: ExtensionDeclaration): string | null {
  for (const { options } of declaration.declaredOptions ?? []) {
    for (const option of options) {
      if (!option.id.startsWith(`${declaration.name}.`)) {
        return `declaration: its option ${option.id} must be named ${declaration.name}.<id>, in its own namespace`;
      }
      const knobs = knobSchemaError(option.knobs ?? []);
      if (knobs !== null) return `declaration: its option ${option.id}: ${knobs}`;
    }
  }
  return null;
}

/** Approval from the trusted, manifest-covered closure supplied by the host. */
export interface ExtensionCodeApproval {
  readonly digest: string;
  readonly manifest?: ExtensionManifest;
}

/**
 * Decode a repository extension's module, the one named `name` (its file's
 * name): its `declaration` export, whose name must be the file's, and its
 * default export, the server entry, a plugin. A declaration that says it
 * is `required` is refused: only kb's build may make that claim, so every
 * repository extension can be switched. So is one with a `host` part, as
 * no host composes a repository extension. So is one that carries what it
 * says about itself (`manifest`, `description`): that is its manifest
 * file's, readable before its code is trusted. A module that exports no
 * entry is a family with no server-only package, so its entry is its
 * declaration's plugin, as a bundled family's is. Its seed is called by
 * the fold, and each node it returns is checked then, so a seed that
 * returns something other than nodes throws there, where its module is
 * refused.
 */

export function decodeExtensionModule(
  module: unknown,
  name: string,
  code?: ExtensionCodeApproval,
): Result.Result<ExtensionEntry, string> {
  const declared = Predicate.hasProperty(module, "declaration") ? module.declaration : undefined;
  if (!isDeclaration(declared)) return Result.fail(`declaration: ${declarationIssue(declared)}`);
  if (declared.name !== name) {
    return Result.fail(`declaration: its name ${declared.name} must be its file's, ${name}`);
  }
  if (declared.textFormats !== undefined) return Result.fail("text formats belong to the build");
  if (declared.points !== undefined)
    return Result.fail(
      "bundled point metadata is host-owned; declare extension points through ctx.declare",
    );
  if (declared.roles !== undefined)
    return Result.fail(
      "role defaults are defined by bundled owners; replacements require host approval",
    );
  if (declared.required !== undefined) {
    return Result.fail(
      "declaration: required is kb's own build's claim; an extension from a repository, a link or an install can always be switched off",
    );
  }
  const { graph: rules, seed, ...rest } = declared;
  const checked = decodeGraph(rules);
  if (Result.isFailure(checked))
    return Result.fail("declaration: graph accepts only a validation check with a decide function");
  if (declared.host !== undefined) {
    return Result.fail(
      "declaration: a host part is kb's own build's claim; no host composes an extension from a repository, a link or an install",
    );
  }
  if (Predicate.hasProperty(declared, "locks")) {
    return Result.fail(
      `declaration: locks belong in ${name}${MANIFEST_SUFFIX}, beside it, which kb reads before anyone trusts the code`,
    );
  }
  if (
    declared.manifest !== undefined ||
    ["description", "replaces", "uses", "reacts"].some((key) =>
      Predicate.hasProperty(declared, key),
    )
  ) {
    return Result.fail(
      `declaration: what an extension says about itself belongs in ${name}${MANIFEST_SUFFIX}, beside it, which kb reads before anyone trusts the code`,
    );
  }
  const options = declaredOptionsIssue(declared);
  if (options !== null) return Result.fail(options);
  const declaration: ExtensionDeclaration = {
    ...rest,
    ...(checked.success && { graph: checked.success }),
    ...(seed && { seed: (at: string) => decodeSeedNodes(seed(at)) }),
  };
  const entry = Predicate.hasProperty(module, "default") ? module.default : undefined;
  return Result.map(
    decodeExtensionPlugin(entry === undefined ? declarationPlugin(declaration) : entry, name, code),
    (plugin) => ({ declaration, entry: plugin }),
  );
}

/** Bind repository and installed roots to the identity verified by their host. */
export function decodeExtensionPlugin(
  entry: unknown,
  name: string,
  code?: ExtensionCodeApproval,
): Result.Result<Plugin, string> {
  if (!isPlugin(entry)) return Result.fail("default export must be a plugin ({ name, apply })");
  if (entry.name !== name)
    return Result.fail(`entry name ${entry.name} must be its extension's, ${name}`);
  const namespace = extensionNamespace(name);
  if (
    entry.namespace !== undefined &&
    entry.namespace !== "" &&
    entry.namespace !== name &&
    entry.namespace !== namespace
  ) {
    return Result.fail(`entry namespace must be ${namespace}`);
  }
  const stated = entry.uses === undefined ? undefined : PointNamesSchema.safeParse(entry.uses);
  if (stated !== undefined && !stated.success)
    return Result.fail(`entry uses: ${stated.error.message}`);
  const requirements = stated?.data;
  const authority = manifestAuthority(code?.manifest);
  return Result.succeed(
    bindPluginAuthority(
      { ...entry, name, ...(requirements === undefined ? {} : { uses: requirements }) },
      {
        pointNamespace: namespace,
        source: "extension",
        ...authority,
        pointContracts: [...extensionContracts(), ...(authority.pointContracts ?? [])],
        defaults: [],
        ...(code === undefined ? {} : { digest: code.digest }),
      },
    ),
  );
}
