/**
 * A node another node's page lists, as a row that opens it (`NodeLinkRow`)
 * and holds what the outline shows under it: its bullet opens those
 * children in place, as ordinary rows. A page's References and a
 * definition's instances are lists of these, a few at a time
 * (DESIGN-UI.md → References).
 */
import { type ReactNode, useState } from "react";
import { childInstanceKey, NodeLinkRow, shownNode, type TagBadge, useGraphRead } from "@kb/ui-sdk";
import { NodeBlock } from "./node-block";

interface LinkedRowProps {
  readonly id: string;
  readonly text: string;
  readonly tags: readonly TagBadge[];
  readonly depth: number;
  /** The key of the list the row stands in, which its own is under. */
  readonly parentKey: string;
  /** What comes before its text: how it relates to the page's node, say. */
  readonly leading?: ReactNode;
}

export function LinkedRow({ id, text, tags, depth, parentKey, leading }: LinkedRowProps) {
  const { outline, schema } = useGraphRead();
  const [expanded, setExpanded] = useState(false);
  const node = outline.get(id) ?? schema.get(id);
  const children =
    node === undefined
      ? []
      : shownNode(node, schema).children.filter((childId) => outline.has(childId));
  const instanceKey = childInstanceKey(parentKey, id);
  return (
    <>
      <NodeLinkRow
        id={id}
        text={text}
        tags={tags}
        depth={depth}
        fold={
          children.length > 0
            ? { open: expanded, toggle: () => setExpanded((was) => !was) }
            : undefined
        }
        leading={leading}
      />
      {expanded &&
        children.map((childId) => (
          <NodeBlock
            key={childId}
            nodeId={childId}
            depth={depth + 1}
            instanceKey={childInstanceKey(instanceKey, childId)}
          />
        ))}
    </>
  );
}
