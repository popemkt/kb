import { Effect, Predicate } from "effect";
import { domainError, ensureDomainError, type DomainError } from "@kb/model";

/** A `node:fs` promise as an effect, for what `FileSystem` has no call for; it fails as a `DomainError`. */
export const disk = <A>(run: () => Promise<A>): Effect.Effect<A, DomainError> =>
  Effect.tryPromise({ try: run, catch: ensureDomainError });

/** True for FileSystem "not found" platform errors (ENOENT on read/stat). */
export function isNotFound(err: unknown): boolean {
  return (
    Predicate.isObject(err) &&
    Predicate.hasProperty(err, "reason") &&
    Predicate.isTagged(err.reason, "NotFound")
  );
}

/** Everything the filesystem can fail with that is not "it is not there". */
export function internal(what: string, err: unknown): DomainError {
  return domainError("internal", `${what}: ${err instanceof Error ? err.message : String(err)}`);
}
