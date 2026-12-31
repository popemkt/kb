import { create } from "zustand";
import type { NodeCommandListing, PageWrites } from "@kb/ui-sdk";

/*
 * Whether the keys are being arranged, all a page has to know of it: what
 * opens and ends it loads with the keys (`text-keys-session.ts`).
 */

/** The keys being arranged, and the row that was written in, which Done goes back to. */
interface Arranging {
  readonly edit: ReturnType<PageWrites["beginEdit"]>;
  readonly back: {
    readonly nodeId: string;
    readonly instanceKey: string | undefined;
    readonly caret: number;
  } | null;
  /** Every command a key can be, read before the edit began: while one is open, a page offers none. */
  readonly commands: readonly NodeCommandListing[];
  /** Where each key was as the row opened up. */
  readonly was: ReadonlyMap<string, DOMRect>;
}

export const useArrangingKeys = create<Arranging | null>(() => null);
