/**
 * Which frames a person makes rows in, by hand. In Trash there is nothing to
 * make: what is there was put there by a delete (DESIGN-UI.md → Trash). This
 * is the one reading of it, for every gesture that makes a row.
 */
import { SYSTEM_IDS } from "@kb/model";

/** Whether a row can be made in the frame `frameId` (null: the top level) by hand. */
export const takesNewRows = (frameId: string | null): boolean => frameId !== SYSTEM_IDS.trash;
