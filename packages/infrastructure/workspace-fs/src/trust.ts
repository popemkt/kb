import { trustLedger, decodeTrustFile, EMPTY, type TrustFile } from "./trust-ledger.ts";
import { hostname } from "node:os";
import { resolve } from "node:path";
import { Effect, Layer, Option } from "effect";
import { FileSystem } from "effect/FileSystem";
import { CodeTrust, LegacyTrust, type TrustProvenance } from "@kb/contracts";
import { currentIso, domainError } from "@kb/model";
import { internal, isNotFound } from "./errors.ts";

/**
 * Per-user trust has no repository input. `machine` names the one its
 * records are for, this host by default, and is asked each time: a host is
 * renamed while a process that holds this port runs.
 */
export function codeTrustLayer(
  machine: () => string = hostname,
): Layer.Layer<CodeTrust, never, FileSystem> {
  return Layer.effect(
    CodeTrust,
    Effect.gen(function* () {
      const { current: onDisk, read, write, locked, changes } = yield* trustLedger;
      const recordEvidence = Effect.fn("kb.trust.recordEvidence")(function* (
        current: TrustFile,
        digest: string,
        provenance?: TrustProvenance,
      ) {
        const here = machine();
        if (
          current.trusted.some(
            (record) =>
              record.digest === digest &&
              record.machine === here &&
              record.name === provenance?.name &&
              record.files === provenance?.files,
          )
        )
          return;
        const at = yield* currentIso;
        yield* write({
          version: 1,
          trusted: [{ digest, machine: here, at, ...provenance }, ...current.trusted],
        });
      });
      const records = Effect.gen(function* () {
        const current = Option.getOrElse(yield* onDisk, () => EMPTY);
        const here = machine();
        return current.trusted.filter((record) => record.machine === here);
      });
      return CodeTrust.of({
        changes,
        records,
        trusted: Effect.fn("kb.trust.trusted")(function* (digests: readonly string[]) {
          const mine = new Set((yield* records).map((record) => record.digest));
          return digests.filter((digest) => mine.has(digest));
        }),
        trust: Effect.fn("kb.trust.trust")(function* (
          digest: string,
          provenance?: TrustProvenance,
        ) {
          return yield* locked(
            Effect.gen(function* () {
              const current = yield* read;
              yield* recordEvidence(current, digest, provenance);
            }),
          );
        }),
        attachSource: Effect.fn("kb.trust.attachSource")(function* (
          digest: string,
          provenance: TrustProvenance,
        ) {
          return yield* locked(
            Effect.gen(function* () {
              const decoded = yield* onDisk;
              if (Option.isNone(decoded)) return false;
              const current = decoded.value;
              const here = machine();
              if (
                !current.trusted.some(
                  (record) => record.digest === digest && record.machine === here,
                )
              )
                return false;
              yield* recordEvidence(current, digest, provenance);
              return true;
            }),
          );
        }),
        retain: Effect.fn("kb.trust.retain")(function* (files: readonly string[]) {
          const keptFiles = new Set(files);
          return yield* locked(
            Effect.gen(function* () {
              const current = yield* read;
              const here = machine();
              const kept = current.trusted.filter(
                (record) =>
                  record.machine !== here ||
                  record.files === undefined ||
                  keptFiles.has(record.files),
              );
              if (kept.length !== current.trusted.length)
                yield* write({ version: 1, trusted: kept });
              return current.trusted.filter((record) => !kept.includes(record));
            }),
          );
        }),
        untrust: Effect.fn("kb.trust.untrust")(function* (digest: string) {
          return yield* locked(
            Effect.gen(function* () {
              const current = yield* read;
              const here = machine();
              const kept = current.trusted.filter(
                (r) => !(r.digest === digest && r.machine === here),
              );
              if (kept.length === current.trusted.length) return;
              yield* write({ version: 1, trusted: kept });
            }),
          );
        }),
      });
    }),
  );
}

/** Root-controlled bytes are visible only to the explicit legacy review/import surface. */
export function legacyTrustLayer(
  machine: () => string = hostname,
): Layer.Layer<LegacyTrust, never, FileSystem> {
  return Layer.effect(
    LegacyTrust,
    Effect.gen(function* () {
      const fs = yield* FileSystem;
      const digests = Effect.fn("kb.legacyTrust.digests")(function* (root: string) {
        const file = resolve(root, ".kb", "trust.json");
        const text = yield* fs
          .readFileString(file)
          .pipe(
            Effect.catch((error) =>
              isNotFound(error)
                ? Effect.succeed(null)
                : Effect.fail(internal("read legacy trust", error)),
            ),
          );
        if (text === null) return [];
        const decoded = decodeTrustFile(text);
        if (Option.isNone(decoded))
          return yield* domainError("invalid_input", `${file} is not a version-1 trust file`);
        const here = machine();
        return [
          ...new Set(
            decoded.value.trusted
              .filter((record) => record.machine === here)
              .map((record) => record.digest),
          ),
        ];
      });
      return LegacyTrust.of({
        digests,
      });
    }),
  );
}
