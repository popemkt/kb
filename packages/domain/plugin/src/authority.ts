import type { StandardSchemaV1 } from "effect/StandardSchema";
import { localPointName, type PointKey, type KernelHost } from "./keys.ts";
import { Result } from "effect";
import type { Plugin } from "./kernel.ts";

export const DEFAULT_REPLACEMENT_PRIORITY = 50;

/** Candidate approval is a host capability, never a field supplied by a plugin. */
interface RoleApproval {
  readonly role: string;
  readonly priority?: number;
}

interface RoleOwner {
  readonly role: string;
  readonly provider: string;
}

interface PointConstraint {
  readonly point: PointKey<unknown>;
  readonly contract: StandardSchemaV1;
}

export interface PluginAuthority {
  /** Undefined is undeclared; an empty list permits no foreign named points. */
  readonly uses?: readonly { readonly point: string; readonly kernel: KernelHost }[];
  readonly pointContracts?: readonly PointConstraint[];
  readonly pointNamespace: string;
  readonly source: "bundled" | "extension";
  readonly replacements: readonly RoleApproval[];
  readonly defaults: readonly RoleOwner[];
  readonly digest?: string;
  /**
   * The secrets its manifest declares, by the name the plugin reads each
   * under, with the reference the host resolves it from, if any. Undefined
   * is undeclared; either way a name not listed is read by no one.
   */
  readonly secrets?: readonly DeclaredSecret[];
}

/** A secret a manifest declares: the name it is read under, and where the key lives. */
export interface DeclaredSecret {
  readonly name: string;
  readonly ref?: string;
}

const authorities = new WeakMap<Plugin, PluginAuthority>();

export function bindPluginAuthority(plugin: Plugin, authority: PluginAuthority): Plugin {
  const bound = { ...plugin };
  authorities.set(
    bound,
    Object.freeze({
      ...authority,
      ...(authority.uses === undefined
        ? {}
        : { uses: Object.freeze(authority.uses.map((entry) => Object.freeze({ ...entry }))) }),
      ...(authority.pointContracts === undefined
        ? {}
        : {
            pointContracts: Object.freeze(
              authority.pointContracts.map((entry) => Object.freeze({ ...entry })),
            ),
          }),
      defaults: Object.freeze(authority.defaults.map((entry) => Object.freeze({ ...entry }))),
      replacements: Object.freeze(
        authority.replacements.map((entry) => Object.freeze({ ...entry })),
      ),
      ...(authority.secrets === undefined
        ? {}
        : {
            secrets: Object.freeze(authority.secrets.map((entry) => Object.freeze({ ...entry }))),
          }),
    }),
  );
  return bound;
}

export function authorityOf(plugin: Plugin): PluginAuthority | undefined {
  return authorities.get(plugin);
}

/** The authority behind each context the kernel handed a plugin, while it is live. */
const contextAuthorities = new WeakMap<object, () => PluginAuthority | undefined>();

/** Record that `context` is a kernel's, acting with what `authority` answers while it is live. */
export function bindContextAuthority(
  context: object,
  authority: () => PluginAuthority | undefined,
): void {
  contextAuthorities.set(context, authority);
}

/**
 * The host-bound authority a plugin context acts with: its plugin's, or
 * its root plugin's for a child. Undefined for an object no kernel handed
 * a plugin, or for a plugin no longer live, so a capability that reads it
 * cannot be reached by naming another plugin.
 */
export function contextAuthority(context: object): PluginAuthority | undefined {
  return contextAuthorities.get(context)?.();
}

/** The host-bound claim is the one authority used by registration and inspection. */
export function replacementClaim(
  authority: PluginAuthority,
  role: string | null,
): Result.Result<(RoleApproval & { readonly priority: number }) | undefined, string> {
  const claim = authority.replacements.find((entry) => entry.role === role);
  if (claim === undefined) return Result.succeed(undefined);
  if (authority.defaults.some((entry) => entry.role === role))
    return Result.fail(`role ${role} already belongs to its default provider`);
  if (authority.source === "extension" && authority.digest === undefined)
    return Result.fail(`role ${role} requires authority for trusted code`);
  const priority = claim.priority ?? DEFAULT_REPLACEMENT_PRIORITY;
  return Number.isFinite(priority)
    ? Result.succeed({ ...claim, priority })
    : Result.fail(`role ${role} requires a finite priority`);
}

/** Own points belong to this authority; foreign dependencies must be declared when bounded. */
export function pointUseAllowed(
  authority: PluginAuthority,
  point: string,
  host: KernelHost,
): boolean {
  return (
    authority.uses === undefined ||
    localPointName(authority.pointNamespace, point) !== undefined ||
    authority.uses.some((use) => use.point === point && use.kernel === host)
  );
}
