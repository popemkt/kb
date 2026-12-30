import { defineExtension, declarationPlugin } from "@kb/contracts";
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
