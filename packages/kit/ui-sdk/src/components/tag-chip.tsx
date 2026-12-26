import type { ReactNode } from "react";
import { HashIcon, XIcon } from "@phosphor-icons/react";
import { cn } from "../lib/cn";
import { tagChipColors } from "../lib/tag-color";
import type { TagBadge } from "../lib/types";
import { KB_REF_ID_ATTR } from "../lib/md-edit";
import { Reveal } from "./reveal";
import { useRowTab } from "./row-tab";

/**
 * A chip's box: the pill that fills the text line box (`.kb-tag`), tinted by
 * `tagChipColors`. Every chip that stands for a node — a tag, an option — is
 * this box, so they read as one kind of thing. The pointer draws an edge in
 * the chip's own ink: its name keeps the contrast it has at rest.
 */
const CHIP_CLASS = cn(
  "inline-flex max-w-full items-center rounded-sm px-1.5 py-0",
  "kb-tag select-none whitespace-nowrap",
  "inset-ring-1 inset-ring-transparent transition-shadow hover:inset-ring-current/40",
);

/**
 * An option value — a node picked from a field's own list — drawn as the
 * chip tags are drawn, in the option's colour. It is a pointer segment (the
 * `[[ref]]` attribute), so a plain click follows it to the option's page,
 * where every node holding the option is listed.
 */
export function OptionChip({ id, label, color }: { id: string; label: string; color: string }) {
  return (
    <span
      className={cn(CHIP_CLASS, "cursor-pointer")}
      style={tagChipColors(color)}
      title={label}
      data-option-chip="true"
      {...{ [KB_REF_ID_ATTR]: id }}
    >
      <span className="truncate">{label}</span>
    </span>
  );
}

/**
 * A second target inside a chip: what the tag does for the node it is on,
 * beside going to the tag (the chip of the tag a node opens through names
 * that view: "Open in Canvas").
 */
export interface TagChipAction {
  readonly label: string;
  readonly icon: ReactNode;
  readonly run: (e: React.MouseEvent) => void;
}

export interface TagChipProps {
  tag: TagBadge;
  onClick?: (e: React.MouseEvent) => void;
  onRemove?: (e: React.MouseEvent) => void;
  action?: TagChipAction | undefined;
  className?: string;
}

/**
 * DESIGN-RESKIN §1.2/1.8 — the one tag chip everywhere.
 * Tokenized via `.kb-tag` / `--type-tag` / `--tag-h`: the pill fills the text
 * line box (Tana parity) and its box metrics live with the token, not here —
 * a component that restates `h-[12px]` is a second source of truth for the
 * same thing. The mark scales in `em`, so it tracks --type-tag for free.
 * Remove × overlays the hash slot so hover never changes measured width
 * (i10 item 2; Tana/CodeFlow placement).
 *
 * An `action` is a segment after the name, behind a hairline: on a pointer
 * that hovers it grows in while the row is hovered or holds focus, so it
 * costs the row nothing at rest; on touch it is always there.
 */
// GAP [[01MANQ27GYPZWRYSM8FAE9RYFE]]: the remove button is inside the go button.
export function TagChip({ tag, onClick, onRemove, action, className }: TagChipProps) {
  const canNavigate = Boolean(onClick);
  const tab = useRowTab();
  const mark = (
    <span
      className="relative inline-flex h-[1em] w-[1em] shrink-0 items-center justify-center"
      data-tag-mark="true"
    >
      <HashIcon
        size="1em"
        weight="bold"
        className={cn(
          "transition-opacity",
          onRemove && "group-hover/tag:opacity-0 group-focus-within/tag:opacity-0",
        )}
        aria-hidden
      />
      {onRemove ? (
        <Reveal by="tag" touch="focus" className="absolute inset-0">
          <button
            type="button"
            className={cn(
              "flex size-full items-center justify-center rounded-sm",
              "inset-ring-1 inset-ring-transparent transition-shadow hover:inset-ring-current/40",
            )}
            onClick={(e) => {
              e.stopPropagation();
              onRemove(e);
            }}
            title={`Remove #${tag.name}`}
            aria-label={`Remove tag ${tag.name}`}
            tabIndex={tab}
            data-tag-remove="true"
          >
            <XIcon size="1em" weight="bold" />
          </button>
        </Reveal>
      ) : null}
    </span>
  );

  const label = <span className="truncate">{tag.name}</span>;

  return (
    <span
      className={cn(CHIP_CLASS, "group/tag gap-1", className)}
      style={tagChipColors(tag.color)}
      data-tag-chip="true"
    >
      {canNavigate ? (
        <button
          type="button"
          className="flex min-w-0 items-center gap-0.5 rounded-sm"
          onClick={onClick}
          title={`Go to: ${tag.name}`}
          aria-label={`Go to tag ${tag.name}`}
          tabIndex={tab}
        >
          {mark}
          {label}
        </button>
      ) : (
        <span className="flex min-w-0 items-center gap-0.5">
          {mark}
          {label}
        </span>
      )}
      {action === undefined ? null : (
        <button
          type="button"
          // Always there, so the chip is as wide at rest as on hover and a
          // row's words never rewrap under the pointer; faint until the row
          // is hovered or holds focus.
          // GAP [[01MAQRH52Y86DMW6Y7Z5T7X46H]]: the contrast guard does not see it.
          className={cn(
            "inline-flex shrink-0 items-center self-stretch border-l border-current/25 pl-1",
            "rounded-r-sm opacity-40 transition-opacity duration-100",
            "group-hover/node:opacity-70 group-focus-within/node:opacity-70",
            "hover:opacity-100 focus-visible:opacity-100",
          )}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            action.run(e);
          }}
          title={action.label}
          aria-label={action.label}
          tabIndex={tab}
          data-tag-action="true"
        >
          {action.icon}
        </button>
      )}
    </span>
  );
}

/**
 * A node's tags, side by side, on as much of the line as they are given:
 * under words they have the whole of it, and after words
 * (`.kb-text-trailing`) the part the words can spare.
 */
export function TagChipGroup({
  tags,
  onTagClick,
  onTagRemove,
  canRemoveTag,
  tagAction,
}: {
  tags: TagBadge[];
  onTagClick?: (tag: TagBadge, e: React.MouseEvent) => void;
  onTagRemove?: (tag: TagBadge, e: React.MouseEvent) => void;
  /** Whether a given tag's remove button is offered; absent means every tag. */
  canRemoveTag?: (tag: TagBadge) => boolean;
  /** The action segment of the chip of the tag it names (`TagChipAction`). */
  tagAction?: (TagChipAction & { readonly tag: string }) | undefined;
}) {
  if (tags.length === 0) return null;
  return (
    <div
      className="kb-tag-group flex max-w-full min-w-0 flex-wrap items-center gap-x-1"
      data-tag-chip-group="true"
    >
      {tags.map((tag) => (
        <TagChip
          key={tag.id}
          tag={tag}
          onClick={onTagClick ? (e) => onTagClick(tag, e) : undefined}
          onRemove={
            onTagRemove && (canRemoveTag === undefined || canRemoveTag(tag))
              ? (e) => onTagRemove(tag, e)
              : undefined
          }
          action={tagAction?.tag === tag.id ? tagAction : undefined}
        />
      ))}
    </div>
  );
}
