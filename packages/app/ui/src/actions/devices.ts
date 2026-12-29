/**
 * What the page asks of the devices that may capture into this kb
 * (DESIGN.md → Raw capture): a code that lets one in, and that one be let in
 * no more. Both are the person's own to ask, so both are the server's to do.
 */
import type { z } from "zod";
import { capturePairCodeDef, captureRevokeDef } from "@kb/operations";
import { failureText } from "@kb/ui-sdk";
import { invoke } from "@/session/runtime";

/** A one-use code, when it stops working, and the device it lets in. */
export type PairingCode = z.infer<typeof capturePairCodeDef.outputSchema>;

export async function issuePairingCode(): Promise<PairingCode> {
  const receipt = await invoke(capturePairCodeDef.id, {});
  if (receipt.status === "failed") throw new Error(failureText(receipt));
  return capturePairCodeDef.outputSchema.parse(receipt.output);
}

export async function revokeDevice(deviceId: string): Promise<void> {
  const receipt = await invoke(captureRevokeDef.id, { deviceId });
  if (receipt.status === "failed") throw new Error(failureText(receipt));
}
