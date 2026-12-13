import { Context, Effect, Schema } from "effect";
import { parseSecretRef, secretRefLabel, type SecretRef } from "@kb/model";
import { contextAuthority, type PluginContext } from "@kb/plugin";

/**
 * Where a process reads a key a secret field refers to (DESIGN.md → Data
 * model → a secret is a reference): kb stores no key, and reads one only
 * through a reference a person wrote, in the process that needs it. A
 * composition root binds it (`kb ui` binds the environment and the platform
 * keychain); the browser never holds one, so it never sees a value.
 */
export interface SecretSource {
  /** The key `ref` names. A failure names the reference, never a value. */
  readonly resolve: (ref: SecretRef) => Effect.Effect<string, SecretError>;
}

/**
 * A reference that cannot be read or written here; failures never include
 * values. Its failure code is `not_found`: the key is not where the call
 * looked for it, whether nothing declares it, its reference names nothing
 * set, or its source refuses it. So an action's effect may yield a read and
 * let a failed one fail the action with a receipt naming the reference.
 */
export class SecretError extends Schema.TaggedError<SecretError>()("Kb/SecretError", {
  message: Schema.String,
}) {
  get code(): "not_found" {
    return "not_found";
  }
}

/** A source that holds no key: every reference fails, naming what it refers to. */
export const NO_SECRETS: SecretSource = {
  resolve: (ref) =>
    Effect.fail(new SecretError({ message: `${secretRefLabel(ref)}: this process reads no keys` })),
};

/**
 * A write capability bound to exactly one trusted reference. Hosts obtain it
 * only after checking the owning binding's machine-local trust. There is no
 * destination argument: a connect action cannot redirect the write.
 */
export interface SecretSink {
  readonly write: (value: string) => Effect.Effect<void, SecretError>;
  /** Forget the value, leaving the reference unset; erasing an unset one succeeds. */
  readonly erase: Effect.Effect<void, SecretError>;
}

/**
 * A source that also keeps: the store a host binds where kb writes a key a
 * person handed it (a pasted client secret, an OAuth refresh token). `place`
 * is where this host keeps a new secret named `name` (the macOS keychain,
 * else the sealed store under the data directory); `sink` writes the one
 * reference it is given, and a kind this host cannot write refuses. Only
 * hosts call `sink`, and only for a reference they chose or have trusted.
 */
export interface SecretStore extends SecretSource {
  readonly place: (name: string) => SecretRef;
  readonly sink: (ref: SecretRef) => SecretSink;
  /** How `place` keeps a secret here, for a person to read (no value). */
  readonly describe: Effect.Effect<string>;
}

/**
 * The keys this process reads for its families' code (`readSecret`): the
 * source a host's composition root binds (`kbRuntimeLayer` binds the
 * process's `systemSecrets`, the one it hands its bundled families). The
 * page never binds one, so no key ever reaches it.
 */
export const HostSecrets = Context.Reference<SecretSource>("kb/HostSecrets", {
  defaultValue: () => NO_SECRETS,
});

/**
 * The key `plugin` reads under `name`: the secret its family's trusted
 * manifest declares by that name, resolved from the reference declared
 * with it through this process's {@link HostSecrets}. A name the manifest
 * does not declare, one declared without a reference, or a context no
 * kernel handed a live plugin is refused, naming why; a failure names the
 * reference, never a value. What a family can read is exactly what a
 * person read on its review sheet before trusting it.
 */
export const readSecret = Effect.fn("kb.ext.readSecret")(function* (
  plugin: PluginContext,
  name: string,
): Effect.fn.Return<string, SecretError> {
  const authority = contextAuthority(plugin);
  if (authority === undefined) {
    return yield* new SecretError({
      message: `${name}: secrets are read through a live plugin's own context`,
    });
  }
  const declared = authority.secrets?.find((secret) => secret.name === name);
  if (declared === undefined) {
    return yield* new SecretError({
      message: `${name}: ${plugin.name} does not declare it in its manifest's capabilities.secrets`,
    });
  }
  const ref = declared.ref === undefined ? null : parseSecretRef(declared.ref);
  if (ref === null) {
    return yield* new SecretError({
      message: `${name}: ${plugin.name}'s manifest declares it with no reference to read it from`,
    });
  }
  return yield* (yield* HostSecrets).resolve(ref);
});
