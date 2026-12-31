import { LOCK_IDS } from "./ids.ts";
import { defineExtension, declarationPlugin } from "@kb/contracts";
import {
  lockCalls,
  nodeLockDef,
  nodeLockEffect,
  nodeUnlockDef,
  nodeUnlockEffect,
} from "./actions.ts";
import {
  lockAdoptDef,
  lockAdoptEffect,
  lockAdoptPreviewDef,
  lockAdoptPreviewEffect,
  lockReleaseDef,
  lockReleaseEffect,
  lockReleasePreviewDef,
  lockReleasePreviewEffect,
} from "./release.ts";
import { seededField } from "@kb/model";
import { lockGraph } from "./graph.ts";

export const locksExtension = defineExtension({
  name: "locks",
  label: "Locks",
  manifest: {
    description: "Keep a note, its children or its values until its holder releases them.",
  },
  graph: lockGraph,
  tags: ["core"],
  required: "Switching off locks would leave protected data open to changes.",
  seed: (at) => [
    seededField(LOCK_IDS.lockField, "lock", "text", at, { show: "never" }),
    seededField(LOCK_IDS.extensionLocksField, "locks", "text", at, { show: "never", one: true }),
    seededField(LOCK_IDS.extensionLockReleaseField, "lock release", "text", at, {
      show: "never",
      one: true,
    }),
  ],
  retires: [
    // #311's lock model: its tag, fields, options and attachment fields go
    // away; conversion runs before these retirements on the same open.
    { from: LOCK_IDS.lockTag },
    { from: LOCK_IDS.lockHolderField },
    { from: LOCK_IDS.lockKeepsField },
    { from: LOCK_IDS.lockKeepsNode },
    { from: LOCK_IDS.lockKeepsChildren },
    { from: LOCK_IDS.lockKeepsFields },
    { from: LOCK_IDS.lockKeepsValues },
    { from: LOCK_IDS.lockFieldsField },
    { from: LOCK_IDS.lockEditField },
    { from: LOCK_IDS.locksField },
    { from: LOCK_IDS.locksTaggedField },
    { from: LOCK_IDS.locksValuesField },
  ],
});
export const locksPlugin = declarationPlugin(locksExtension);

export { lockAdoptDef, lockAdoptPreviewDef, lockReleaseDef, lockReleasePreviewDef };
export const lockApprovalGuards = Object.values(lockCalls);

// Caller actions belong to the root namespace. Their provider is still the locks family.
const caller = {
  source: "core",
  aliases: [],
  runsAs: "caller",
  bundled: locksExtension.name,
} as const;
export const lockPageActions = [
  { ...caller, def: nodeLockDef, effect: nodeLockEffect },
  { ...caller, def: nodeUnlockDef, effect: nodeUnlockEffect },
];
export const lockServerActions = [
  { ...caller, def: lockReleasePreviewDef, effect: lockReleasePreviewEffect },
  { ...caller, def: lockReleaseDef, effect: lockReleaseEffect },
  { ...caller, def: lockAdoptPreviewDef, effect: lockAdoptPreviewEffect },
  { ...caller, def: lockAdoptDef, effect: lockAdoptEffect },
];

export { pageLocks, lockRefusalFor, type LockRule } from "./lock.ts";
export { LOCK_IDS } from "./ids.ts";
export {
  LOCK_PEOPLE,
  placedLocksOf,
  declaredLocksOf,
  encodeLockDeclaration,
  encodePlacedLock,
} from "./lock-record.ts";
