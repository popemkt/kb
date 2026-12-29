/**
 * The devices that may capture into a store (DESIGN.md → Raw capture), and the
 * two actions on them that are a person's: letting one in, and letting it in
 * no more. The page reads and asks by this module, so it imports no handler;
 * what the store's host does of them is `capture-pairing.ts`.
 */
import { z } from "zod";
import { CAPTURE_PAIR_CODE, CAPTURE_REVOKE, type ActionDefinition } from "@kb/contracts";
import { strValueOf, trashRootOf, type KbNode, type StoredGraph } from "@kb/model";
import { CAPTURE_IDS, recordsIn } from "./capture-model.ts";

/** What the devices are read from: a store's graph, or the page's own rows of one. */
interface DeviceRows<Row> {
  readonly get: (id: string) => Row | undefined;
  readonly parentOf: (id: string) => string | undefined;
}
type DeviceRow = Pick<KbNode, "props" | "children">;

/** The devices that may capture, and those asked in by a code: none while their list is in Trash. */
export const devicesIn = <Row extends DeviceRow>(rows: DeviceRows<Row>): Row[] =>
  trashRootOf(rows, CAPTURE_IDS.devices) === undefined ? recordsIn(rows, CAPTURE_IDS.devices) : [];

/** The devices that may capture: each traded its code for a credential, and none was revoked. */
export const pairedDevices = <Row extends DeviceRow>(rows: DeviceRows<Row>): Row[] =>
  devicesIn(rows).filter(
    (record) =>
      strValueOf(record, CAPTURE_IDS.expiry) === null &&
      strValueOf(record, CAPTURE_IDS.digest) !== null,
  );

export function captureCredential(stored: StoredGraph, digest: string) {
  return pairedDevices(stored).find((record) => strValueOf(record, CAPTURE_IDS.digest) === digest);
}

export const capturePairCodeDef = {
  id: CAPTURE_PAIR_CODE,
  title: "Issue a capture pairing code",
  description:
    "Issue a one-use code, valid for ten minutes, that lets the device it is given to capture into this store. Refused while the capture devices are in Trash.",
  mode: { kind: "write", approval: "required" },
  inputSchema: z.object({}),
  outputSchema: z.object({ code: z.string(), expiresAt: z.string(), deviceId: z.string() }),
} satisfies ActionDefinition;

export const captureRevokeDef = {
  id: CAPTURE_REVOKE,
  title: "Revoke a capture device",
  description:
    "Revoke a device's capture credential, or its unused code. It captures no more until it is paired again.",
  mode: { kind: "write", approval: "required" },
  inputSchema: z.object({ deviceId: z.string() }),
  outputSchema: z.object({ deviceId: z.string() }),
} satisfies ActionDefinition;
