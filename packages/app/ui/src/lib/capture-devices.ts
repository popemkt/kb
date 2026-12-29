import { pairedDevices } from "@kb/operations";
import type { GraphRead } from "@kb/ui-sdk";

/** The devices that may capture into this kb, as the page's graph has them. */
export const devicesOf = ({ schema }: GraphRead) =>
  pairedDevices({
    get: (id) => schema.get(id),
    parentOf: (id) => schema.get(id)?.parentId ?? undefined,
  });
