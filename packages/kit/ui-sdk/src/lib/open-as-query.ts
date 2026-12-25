/**
 * Open as query (DESIGN-UI.md → Outline editor, "Open as query"): what a
 * surface lists, saved as a query node that answers it and opened, so its
 * views, filters and sorts are every query's.
 */
import type { Condition } from "@kb/query";
import { SYSTEM_IDS } from "@kb/model";
import { browserHost } from "../host";
import { conditionsEdn } from "../query";

interface QueryToOpen {
  /** What it answers, naming tags, fields and nodes by id. */
  readonly conditions: readonly Condition[];
  /** The node it goes under; null where captures go. */
  readonly parent: string | null;
  /** Its name; empty when left out. */
  readonly text?: string;
}

/** Save `query` as a node, one write, then `open` it. A refused write says why itself, and opens nothing. */
export async function openAsQuery(
  { conditions, parent, text }: QueryToOpen,
  open: (id: string) => void,
): Promise<void> {
  const added = await browserHost().writes.addMatchingNode({
    ...(parent === null ? {} : { parent }),
    ...(text === undefined ? {} : { text }),
    tags: [],
    props: [{ field: SYSTEM_IDS.queryField, value: { t: "str", v: conditionsEdn(conditions) } }],
  });
  if (added !== null) open(added.id);
}
