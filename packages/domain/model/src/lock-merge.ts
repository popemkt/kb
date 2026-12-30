import {
  declaredLocksOf,
  placedByHolder,
  joinDeclarations,
  joinLocks,
  encodeLockDeclaration,
  encodeLockRelease,
  encodePlacedLock,
  lockReleaseOf,
  unreadableLockOn,
} from "./lock-record.ts";
import { LOCK_FIELDS, SYSTEM_IDS, type KbNode } from "./model.ts";
import { changedBy, type FieldMerge } from "./merge.ts";
type Content = Pick<KbNode, "props">;

function extLock(side: Content | undefined) {
  return {
    declared: declaredLocksOf(side),
    release: lockReleaseOf(side),
  };
}

export const lockMerge: FieldMerge = {
  ownFields: LOCK_FIELDS,
  merge(id, base, ours, theirs, conflict) {
    for (const side of [base, ours, theirs]) {
      if (unreadableLockOn(side)) {
        throw new Error(`${id} has a lock record this version of kb cannot read`);
      }
    }
    const choose = <T>(
      prior: T | undefined,
      a: T | undefined,
      b: T | undefined,
      join: (left: T, right: T) => T,
    ): T | undefined => {
      const side = changedBy(prior, a, b);
      if (side === "ours") return a;
      if (side === "theirs") return b;
      conflict("modified-both-lock");
      if (a === undefined) return b;
      return b === undefined ? a : join(a, b);
    };
    const prior = placedByHolder(base),
      left = placedByHolder(ours),
      right = placedByHolder(theirs);
    const props: KbNode["props"] = {};
    for (const holder of [...new Set([...left.keys(), ...right.keys()])].toSorted()) {
      const entry = choose(prior.get(holder), left.get(holder), right.get(holder), (a, b) => ({
        holder,
        ...joinLocks(a, b),
      }));
      if (entry !== undefined)
        (props[SYSTEM_IDS.lockField] ??= []).push({ t: "str", v: encodePlacedLock(entry) });
    }
    // Declaration and release mark are one lock: a release wins only when the other side left the declaration alone.
    const ext = choose(extLock(base), extLock(ours), extLock(theirs), (a, b) => ({
      declared:
        a.declared === null
          ? b.declared
          : b.declared === null
            ? a.declared
            : joinDeclarations(a.declared, b.declared),
      release:
        a.release === null || b.release === null
          ? null
          : {
              at: a.release.at < b.release.at ? a.release.at : b.release.at,
              count: Math.max(a.release.count, b.release.count),
            },
    }));
    if (ext?.declared)
      props[SYSTEM_IDS.extensionLocksField] = [
        { t: "str", v: encodeLockDeclaration(ext.declared) },
      ];
    if (ext?.release)
      props[SYSTEM_IDS.extensionLockReleaseField] = [
        { t: "str", v: encodeLockRelease(ext.release) },
      ];
    return props;
  },
};
