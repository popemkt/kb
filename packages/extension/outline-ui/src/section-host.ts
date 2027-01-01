import { createContext } from "react";
import type { PageWrites } from "@kb/ui-sdk";

/** The outline a section of a page draws in place has a host of its own in the page's pane. */
export const SectionHost = createContext<string | null>(null);

/** Makes the node a section's outline stands on, as part of the first write in it. */
type Make = (writes: PageWrites) => Promise<unknown>;
export const MakeHolder = createContext<Make | null>(null);

/** The node that holds what a section's fields show, and how it is made. */
export interface SectionHolder {
  readonly id: string;
  /** What its fields are drawn under, to the keyboard. */
  readonly instanceKey: string;
  readonly make: Make | null;
}

/** What a section draws over its rows: a definition's fields, and with a holder their values. */
export interface SectionFieldsProps {
  readonly nodeId: string;
  readonly holder?: SectionHolder | undefined;
}
