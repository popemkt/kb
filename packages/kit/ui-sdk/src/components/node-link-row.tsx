/**
 * A row that names a node another node's page lists and opens it: a
 * reference, a section's entry (DESIGN-UI.md → Node pages → sections below
 * the outline). It reads as an outline row does, with the node's bullet,
 * its text drawn as markdown with its refs followed, and its tags, but it
 * is not the node's place: it is a link, and clicking it opens the node. The
 * keyboard reaches it as a line of the page's sections (`PageSections` in
 * `@kb/outline-ui`), and Tab goes through what it draws only from there.
 */
import { type ReactNode, useState } from "react";
import { useFollow, useNodes, useOpenNode, useRefLook } from "../hooks";
import { bulletClickIntent, nodeTarget } from "../lib/follow";
import { pressKeepsKeyboard } from "../lib/page-keyboard";
import type { OutlineNode, TagBadge } from "../lib/types";
import { Bullet } from "./bullet";
import { MdView } from "./md-view";
import { NodeRow } from "./node-row";
import { RowActions } from "./reveal";
import { RowTabProvider } from "./row-tab";
import { TagChipGroup } from "./tag-chip";

/** Whether what the list draws under the row is shown, and how to switch it. */
interface NodeLinkFold {
  readonly open: boolean;
  readonly toggle: () => void;
}

interface NodeLinkRowProps {
  readonly id: string;
  /** The text it reads, as its row would draw it. */
  readonly text: string;
  readonly tags: readonly TagBadge[];
  /** Said after its text, muted: where it is filed, say. */
  readonly aside?: string | undefined;
  /** Indent steps before the row, as an outline row's depth. */
  readonly depth?: number;
  /**
   * What the list draws under the row folds by its bullet, as an outline
   * row's children do (`bulletClickIntent`): a plain click toggles it, a
   * ⌘/Ctrl-click opens the node, and a closed row's bullet has its halo. `→`
   * and `←` on the row open and close it. Without one, the bullet opens the
   * node.
   */
  readonly fold?: NodeLinkFold | undefined;
  /**
   * An action on the node the row names (Link, say), laid over the right end
   * of its words (`RowActions`).
   */
  readonly action?: ReactNode;
}

export function NodeLinkRow({ id, text, tags, aside, depth = 0, fold, action }: NodeLinkRowProps) {
  const open = useOpenNode();
  const follow = useFollow();
  const refs = useRefLook();
  const node = useNodes().get(id);
  /** The keyboard is on the row, or on something it draws. */
  const [held, setHeld] = useState(false);
  // A node outside the page's scope is still named: its bullet is drawn from the row.
  const bulletNode: OutlineNode = node ?? {
    id,
    text,
    parentId: null,
    children: [],
    collapsed: true,
    props: {},
    createdAt: "",
    updatedAt: "",
    tags: [...tags],
  };

  const row = (
    <NodeRow
      role="link"
      depth={depth}
      nodeId={id}
      isResting={held}
      isOpen={fold?.open}
      className="w-full text-left"
      onRowClick={() => open(id)}
      bullet={
        <Bullet
          node={bulletNode}
          isRef
          collapsible={fold !== undefined}
          collapsed={fold !== undefined && !fold.open}
          onMouseDown={fold === undefined ? undefined : pressKeepsKeyboard}
          onClick={(e) => {
            e.stopPropagation();
            const intent = bulletClickIntent(e, fold !== undefined);
            if (intent === "toggle") fold?.toggle();
            else if (intent === "beside") follow(nodeTarget(id), "beside");
            else open(id);
          }}
        />
      }
      content={
        <>
          {/* The words' own column, which an action is laid over: the
              tags after it stay uncovered and tappable. */}
          <div className="relative min-w-0 flex-1" data-row-words="true">
            <MdView
              text={text}
              aside={aside}
              className="text-foreground/85"
              onFollow={follow}
              refs={refs}
            />
            {action !== undefined && <RowActions touch="rest">{action}</RowActions>}
          </div>
          {tags.length > 0 && (
            <span className="kb-text-trailing flex" data-node-trailing="true">
              <TagChipGroup
                tags={[...tags]}
                onTagClick={(tag, e) => {
                  e.stopPropagation();
                  open(tag.id);
                }}
              />
            </span>
          )}
        </>
      }
    />
  );
  return (
    <div
      className="contents"
      onFocus={() => setHeld(true)}
      onBlur={(e) => setHeld(e.currentTarget.contains(e.relatedTarget))}
    >
      <RowTabProvider value={held}>{row}</RowTabProvider>
    </div>
  );
}
