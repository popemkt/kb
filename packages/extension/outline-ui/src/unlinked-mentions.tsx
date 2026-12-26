import { browserHost, NodeLinkRow } from "@kb/ui-sdk";
import { RowActionButton } from "./row-action-button";
import type { UnlinkedMentionRow } from "./unlinked-mentions-model";

function linkMention({ node, linkedText }: UnlinkedMentionRow) {
  void browserHost().writes.setNodeText(node.id, linkedText, node.text);
}

/**
 * An unlinked mention: the row that names the node in plain text, and its
 * Link, which turns the matched words into a reference. Link is the row's
 * action, so it shows on hover or focus without moving the row's words.
 */
export function MentionRow({
  row,
  depth,
  linkable,
}: {
  readonly row: UnlinkedMentionRow;
  readonly depth: number;
  /** Whether the match is read from settled text the write may name. */
  readonly linkable: boolean;
}) {
  return (
    <div data-unlinked-mention-id={row.node.id}>
      <NodeLinkRow
        id={row.node.id}
        text={row.node.text}
        tags={row.node.tags}
        depth={depth}
        action={
          <RowActionButton
            data-link-mention={row.node.id}
            title="Turn the matched words into a reference"
            disabled={!linkable}
            onClick={() => linkMention(row)}
          >
            Link
          </RowActionButton>
        }
      />
    </div>
  );
}
