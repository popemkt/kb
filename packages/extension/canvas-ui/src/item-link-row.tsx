/**
 * The inspector's link row: where the item leads when followed (`link`),
 * written as text and committed as one change — a web address, a node by
 * its reference (`[[id]]`, or a bare id), an item on it after `#`, or an
 * item on this canvas as `#item` — with where it leads said beneath, and
 * the follow (⌘↵) and clear buttons.
 */
import { useState } from "react";
import { withLink, type CanvasItemLink, type CanvasNode, type CanvasWorld } from "@kb/canvas";
import { EnumSelect } from "@kb/ui-sdk";
import { withHint } from "./canvas-keymap";
import { leadsTo, linkOfText, textOfLink } from "./item-link-text";
import type { CanvasPageTab } from "./canvas-page-strip";

// GAP [[01M5486YWGBMNG9G60EY4MPS0X]] people cannot pick a canvas item as a link target
export function LinkRow({
  item,
  world,
  pages,
  onChange,
  onFollow,
}: {
  item: CanvasNode;
  world: CanvasWorld;
  /** The board's other pages: a link to one is a pick, not typed. */
  pages: readonly CanvasPageTab[];
  onChange: (item: CanvasNode) => void;
  onFollow: (link: CanvasItemLink) => void;
}) {
  // A new link from outside remounts the row (its `key`), so the draft starts from it.
  const [draft, setDraft] = useState(textOfLink(item.link));
  const [unread, setUnread] = useState(false);
  const commit = () => {
    const link = linkOfText(draft);
    setUnread(link === null);
    if (link === null || textOfLink(link) === textOfLink(item.link)) return;
    onChange(withLink(item, link));
  };
  return (
    <div className="flex flex-col gap-1 px-2.5 pb-1.5">
      <label
        className="flex flex-col gap-0.5"
        title="A web address, [[a node]], [[a canvas]]#item, or #item here"
      >
        <span className="text-meta text-faint-foreground">Link</span>
        <input
          aria-label="Link"
          placeholder="https://…, [[node]] or #item"
          aria-invalid={unread}
          className="h-7 w-full rounded-md border border-border bg-background px-2 text-ui text-foreground aria-[invalid=true]:border-destructive/60"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit();
            if (e.key === "Escape") {
              e.stopPropagation();
              setDraft(textOfLink(item.link));
              setUnread(false);
            }
          }}
        />
      </label>
      {pages.length > 0 && (
        <EnumSelect
          label="Link to a page"
          className="h-7 rounded-md border border-border bg-background px-1.5 text-label text-muted-foreground"
          value=""
          options={[
            { value: "", label: "Link to a page…" },
            ...pages.map((page) => ({ value: page.id, label: page.label })),
          ]}
          onChange={(page) => {
            if (page !== "") onChange(withLink(item, { node: page }));
          }}
        />
      )}
      {item.link !== undefined && (
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-label text-faint-foreground">
            {leadsTo(item.link, world)}
          </span>
          <span className="flex shrink-0 gap-1">
            <button
              type="button"
              className="rounded-md px-1.5 py-0.5 text-label text-faint-foreground hover:bg-foreground/5 hover:text-foreground"
              title={withHint("Follow", { type: "followLink" })}
              onClick={() => item.link !== undefined && onFollow(item.link)}
            >
              Follow
            </button>
            <button
              type="button"
              className="rounded-md px-1.5 py-0.5 text-label text-faint-foreground hover:bg-foreground/5 hover:text-foreground"
              onClick={() => onChange(withLink(item, undefined))}
            >
              Clear
            </button>
          </span>
        </div>
      )}
    </div>
  );
}
