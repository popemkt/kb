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
import { SYSTEM_IDS, seededField } from "@kb/model";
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
    seededField(SYSTEM_IDS.lockField, "lock", "text", at, { show: "never" }),
    seededField(SYSTEM_IDS.extensionLocksField, "locks", "text", at, { show: "never", one: true }),
    seededField(SYSTEM_IDS.extensionLockReleaseField, "lock release", "text", at, {
      show: "never",
      one: true,
    }),
  ],
  retires: [
    // #311's lock model: its tag, fields, options and attachment fields go
    // away; conversion runs before these retirements on the same open.
    { from: SYSTEM_IDS.lockTag },
    { from: SYSTEM_IDS.lockHolderField },
    { from: SYSTEM_IDS.lockKeepsField },
    { from: SYSTEM_IDS.lockKeepsNode },
    { from: SYSTEM_IDS.lockKeepsChildren },
    { from: SYSTEM_IDS.lockKeepsFields },
    { from: SYSTEM_IDS.lockKeepsValues },
    { from: SYSTEM_IDS.lockFieldsField },
    { from: SYSTEM_IDS.lockEditField },
    { from: SYSTEM_IDS.locksField },
    { from: SYSTEM_IDS.locksTaggedField },
    { from: SYSTEM_IDS.locksValuesField },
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
