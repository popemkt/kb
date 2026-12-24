/**
 * A node another node's page lists, as a row that opens it (`NodeLinkRow`)
 * and holds what the outline shows under it: its bullet opens those
 * children in place, as ordinary rows. A page's References and a
 * definition's instances are lists of these, a few at a time
 * (DESIGN-UI.md → References).
 */
import { type ReactNode, useState } from "react";
import {
  childInstanceKey,
  NodeLinkRow,
  OutlineLine,
  shownNode,
  type TagBadge,
  useGraphRead,
} from "@kb/ui-sdk";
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

/** A line on the text column that reveals the next few (`step`) of what a list holds back. */
export function ShowMore({
  depth,
  hidden,
  step,
  noun,
  onMore,
}: {
  readonly depth: number;
  readonly hidden: number;
  readonly step: number;
  readonly noun?: string;
  readonly onMore: () => void;
}) {
  const next = Math.min(hidden, step);
  const label = [`Show ${next} more`, noun].filter(Boolean).join(" ");
  return (
    <OutlineLine
      depth={depth}
      text={
        <button
          type="button"
          className="-ml-1 rounded-xs px-1 py-0.5 text-caption text-foreground/50 hover:bg-foreground/5 hover:text-foreground transition-colors duration-100 cursor-pointer"
          data-show-more="true"
          onClick={onMore}
        >
          {label}
          {hidden > next && <span className="text-foreground/35"> · {hidden} hidden</span>}
        </button>
      }
    />
  );
}
