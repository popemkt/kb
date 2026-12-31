import type { ActionRequest } from "@kb/contracts";

/** Which way a press goes through the history. */
export type HistoryDirection = NonNullable<ActionRequest["history"]>;
