import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowSquareOutIcon, HashIcon, XIcon } from "@phosphor-icons/react";
import { isWritableField, SYSTEM_IDS, type RefState } from "@kb/model";
import { nodePath } from "@kb/views";
import { browserHost, BrowserHostService } from "../host";
import { useFollow, useGraphRead } from "../hooks";
import { cn } from "../lib/cn";
import { followTag, type Follow } from "../lib/follow";
import { KB_REF_ID_ATTR } from "../lib/md-edit";
import { usePane, usePanePage } from "../lib/pane";
import { currentService, useContributions } from "../lib/plugins.ts";
import type { SchemaIndex } from "../lib/schema";
import { tagChipColors } from "../lib/tag-color";
import { tagOpeningOf, type TagOpening } from "../lib/tag-opening";
import type { OutlineNode, TagBadge } from "../lib/types";
import { ViewPoint } from "../lib/view-point.ts";
import { RefName } from "./ref-name";
import { Reveal } from "./reveal";
import { useRowTab } from "./row-tab";

/**
 * A chip's box: the pill that fills the text line box (`.kb-tag`), tinted by
 * `tagChipColors`. Every chip that stands for a node — a tag, an option — is
 * this box, so they read as one kind of thing. At rest its ink is whole, and
 * the pointer fades the pill (DESIGN-UI.md → Design tokens → Inks).
 */
const CHIP_CLASS = cn(
  "inline-flex max-w-full items-center rounded-sm px-1.5 py-0",
  "kb-tag select-none whitespace-nowrap",
  "transition-opacity hover:opacity-70",
);

/**
 * An option value — a node picked from a field's own list — drawn as the
 * chip tags are drawn, in the option's colour. It is a pointer segment (the
 * `[[ref]]` attribute), so a plain click follows it to the option's page,
 * where every node holding the option is listed.
 */
export function OptionChip({
  id,
  label,
  color,
  state,
}: {
  id: string;
  label: string;
  color: string;
  /** The option's state (`refStateIn`), which its name wears. */
  state: RefState;
}) {
  return (
    <span
      className={cn(CHIP_CLASS, "cursor-pointer")}
      style={tagChipColors(color)}
      title={label}
      data-option-chip="true"
      {...{ [KB_REF_ID_ATTR]: id }}
    >
      <RefName className="truncate" name={label} state={state} />
    </span>
  );
}

/**
 * A second target inside a chip: what the tag does for the node it is on,
 * beside going to the tag (the chip of the tag a node opens through names
 * that view: "Open in Canvas").
 */
interface TagChipAction {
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
/**
 * Safety wait before a tag chip's overlaid Remove button becomes visible and
 * pressable on pointer hover (DESIGN-UI.md → Hidden, it takes no press).
 */
const REMOVE_ARM_DELAY_MS = 200;

/**
 * Decides whether a tag chip's overlaid Remove button is shown (`keyboardFocused
 * || hoverArmed`). `shown` flips hash visibility, Remove's opacity, and Remove's
 * pointer events in the same render with no fade, in every motion setting.
 *
 * - `keyboardFocused` tracks Remove's own `:focus-visible` and blur only;
 *   pointer leave never clears it.
 * - `hoverArmed` arms 200 ms after a real `pointermove` inside the pill for any
 *   non-touch pointer (mouse or hovering pen). Stationary reflow when a
 *   neighbouring tag disappears emits only `pointerenter` (no `pointermove`),
 *   so the sliding pill stays unarmed until the person moves the pointer.
 */
function useRemoveShown(enabled: boolean) {
  const [keyboardFocused, setKeyboardFocused] = useState(false);
  const [hoverArmed, setHoverArmed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = () => {
    if (timer.current !== null) {
      clearTimeout(timer.current);
      timer.current = null;
    }
  };

  useEffect(
    () => () => {
      if (timer.current !== null) {
        clearTimeout(timer.current);
        timer.current = null;
      }
    },
    [],
  );

  return {
    shown: enabled && (keyboardFocused || hoverArmed),
    chipProps: {
      onPointerMove: (e: React.PointerEvent) => {
        if (!enabled || e.pointerType === "touch" || e.buttons !== 0) return;
        if (hoverArmed || timer.current !== null) return;
        timer.current = setTimeout(() => {
          timer.current = null;
          setHoverArmed(true);
        }, REMOVE_ARM_DELAY_MS);
      },
      onPointerDown: () => {
        if (!hoverArmed) clearTimer();
      },
      onPointerLeave: () => {
        clearTimer();
        setHoverArmed(false);
      },
    },
    removeProps: {
      onFocus: (e: React.FocusEvent<HTMLButtonElement>) => {
        if (e.currentTarget.matches(":focus-visible")) setKeyboardFocused(true);
      },
      onBlur: () => setKeyboardFocused(false),
    },
  };
}

export function TagChip({ tag, onClick, onRemove, action, className }: TagChipProps) {
  // A tag that is gone has no page to go to; it is still taken off the node here.
  const canNavigate = onClick !== undefined && tag.state !== "gone";
  const tab = useRowTab();
  const remove = useRemoveShown(Boolean(onRemove));

  const mark = (
    <span
      className="inline-flex h-[1em] w-[1em] shrink-0 items-center justify-center"
      data-tag-mark="true"
    >
      <HashIcon size="1em" weight="bold" className={cn(remove.shown && "opacity-0")} aria-hidden />
    </span>
  );

  const label = <RefName className="truncate" name={tag.name} state={tag.state} />;

  return (
    <span
      className={cn(
        CHIP_CLASS,
        "group/tag gap-1",
        tag.state === "gone" && "text-muted-foreground",
        className,
      )}
      style={tagChipColors(tag.color)}
      data-tag-chip="true"
      {...remove.chipProps}
    >
      <span className="relative flex min-w-0 items-center gap-0.5">
        {canNavigate ? (
          <button
            type="button"
            className="flex min-w-0 cursor-pointer items-center gap-0.5 rounded-sm"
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
        {onRemove ? (
          <Reveal
            by="tag"
            touch="focus"
            className="absolute top-1/2 left-0 h-[1em] w-[1em] -translate-y-1/2 transition-none"
            style={
              remove.shown
                ? { opacity: 1, pointerEvents: "auto" }
                : { opacity: 0, pointerEvents: "none" }
            }
          >
            <button
              type="button"
              className="flex size-full cursor-pointer items-center justify-center rounded-sm opacity-60 hover:opacity-100 focus-visible:opacity-100"
              {...remove.removeProps}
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
      {action === undefined ? null : (
        <button
          type="button"
          // Always there, so the chip is as wide at rest as on hover and a
          // row's words never rewrap under the pointer; faint until the row,
          // page header, or chip is hovered or holds focus.
          // GAP [[01MAQRH52Y86DMW6Y7Z5T7X46H]]: the contrast guard does not see it.
          className={cn(
            "inline-flex shrink-0 cursor-pointer items-center self-stretch border-l border-current/25 pl-1",
            "rounded-r-sm opacity-40 transition-opacity duration-100",
            "group-hover/node:opacity-70 group-focus-within/node:opacity-70",
            "group-hover/header:opacity-70 group-focus-within/header:opacity-70",
            "group-hover/tag:opacity-70 group-focus-within/tag:opacity-70",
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

export type TagChipGroupProps =
  | {
      /** A node whose own tags are drawn on an editing surface (navigate, remove gated by locks/virtuality, tag view action). */
      readonly node: Pick<OutlineNode, "id" | "props" | "tags">;
    }
  | {
      readonly node?: undefined;
      readonly tags: TagBadge[];
      /** Follow a clicked tag pill through `followTag` (plain = open, Shift = beside, ⌘/Ctrl = reveal). */
      readonly onFollow?: Follow;
      readonly onTagRemove?: (tag: TagBadge, e: React.MouseEvent) => void;
      /** Whether a given tag's remove button is offered; absent means every tag. */
      readonly canRemoveTag?: (tag: TagBadge) => boolean;
      /** The action segment of the chip of the tag it names (`TagChipAction`). */
      readonly tagAction?: (TagChipAction & { readonly tag: string }) | undefined;
    };

/**
 * A node's tags, side by side, on as much of the line as they are given:
 * under words they have the whole of it, and after words
 * (`.kb-text-trailing`) the part the words can spare.
 *
 * Passed `node`, it renders that node's editable tag pills with the one
 * standard behaviour: navigation (`followTag`), lock- and virtual-gated
 * removal (`canRemoveNodeTag`), and any tag default-view action
 * (`useNodeTagAction`, e.g. "Open in Canvas"). Passed `tags` with `onFollow`,
 * it renders read-only navigable pills (e.g. `NodeLinkRow`, `ResolvedRefRow`).
 */
export function TagChipGroup(props: TagChipGroupProps) {
  // Keyed by node id so switching the subject node between pointerdown and
  // pointerup unmounts the armed chip and cancels the press on the new node.
  if (props.node !== undefined) {
    return <ConnectedNodeTagChips key={props.node.id} node={props.node} />;
  }
  const { tags, onFollow, onTagRemove, canRemoveTag, tagAction } = props;
  if (tags.length === 0) return null;
  const handleClick =
    onFollow === undefined
      ? undefined
      : (tag: TagBadge, e: React.MouseEvent) => followTag(onFollow, tag, e);
  return (
    <div
      className="kb-tag-group flex max-w-full min-w-0 flex-wrap items-center gap-x-1"
      data-tag-chip-group="true"
    >
      {tags.map((tag) => (
        <TagChip
          key={tag.id}
          tag={tag}
          onClick={handleClick ? (e) => handleClick(tag, e) : undefined}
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

/**
 * Whether a person may remove `tagId` from `nodeId`: never on a virtual node
 * served from its source file, never when the core system-write rule closes
 * `sys.f.type` (`isWritableField`), and never when an active lock refuses the
 * untag (`browserHost().rules.gesture`). One rule for every surface that offers a
 * node's tags.
 */
function canRemoveNodeTag(
  nodeId: string,
  tagId: string,
  schema: SchemaIndex,
  isVirtual: (id: string) => boolean,
): boolean {
  if (isVirtual(nodeId)) return false;
  const node = schema.get(nodeId) ?? { id: nodeId, props: {} };
  if (!isWritableField(node, SYSTEM_IDS.typeField, schema.get(SYSTEM_IDS.typeField))) {
    return false;
  }
  return (
    browserHost().rules.gesture({ kind: "untag", id: nodeId, tagId }, (id) => schema.get(id)) ===
    null
  );
}

/**
 * Build the chip action segment ("Open in …") from an already-resolved
 * `TagOpening`, navigating the current pane to that view. Omitted when the
 * pane's own page already shows that view for this node; an embedded view
 * (`inline`, `preview`, `row`) inside another page keeps the action.
 */
function useTagOpeningAction(
  node: Pick<OutlineNode, "id" | "props"> | undefined,
  opening: TagOpening | null,
): (TagChipAction & { readonly tag: string }) | undefined {
  const pane = usePane();
  const panePage = usePanePage();
  return useMemo(() => {
    const host = currentService(BrowserHostService);
    if (node === undefined || host === undefined || opening === null) return undefined;
    if (panePage?.view === opening.key.id && panePage.nodeId === node.id) return undefined;
    return {
      tag: opening.tag,
      label: `Open in ${opening.key.label}`,
      icon: <ArrowSquareOutIcon size="1em" weight="bold" />,
      run: () => host.navigatePane(pane, nodePath(node.id, opening.key.option)),
    };
  }, [node, opening, pane, panePage]);
}

interface BoundNodeTagChipsProps {
  readonly nodeId: string;
  readonly node: Pick<OutlineNode, "id" | "props"> | undefined;
  readonly tags: TagBadge[];
  readonly schema: SchemaIndex;
  readonly isVirtual: (id: string) => boolean;
  readonly onFollow: Follow;
  readonly onRemoveTag: (tagId: string) => void;
  /** Pre-resolved `tagOpeningOf` when the row already computed it (e.g. `NodeBlock`). */
  readonly tagOpening?: TagOpening | null | undefined;
}

function ResolvedNodeTagChips({
  nodeId,
  node,
  tags,
  schema,
  isVirtual,
  onFollow,
  onRemoveTag,
  opening,
}: Omit<BoundNodeTagChipsProps, "tagOpening"> & { readonly opening: TagOpening | null }) {
  const tagAction = useTagOpeningAction(node, opening);
  return (
    <TagChipGroup
      key={nodeId}
      tags={tags}
      onFollow={onFollow}
      onTagRemove={(tag, e) => {
        e.stopPropagation();
        onRemoveTag(tag.id);
      }}
      canRemoveTag={(tag) => canRemoveNodeTag(nodeId, tag.id, schema, isVirtual)}
      tagAction={tagAction}
    />
  );
}

/** Resolves `tagOpeningOf` via `ViewPoint` when the surface did not pre-resolve it. */
function ResolvingNodeTagChips(props: Omit<BoundNodeTagChipsProps, "tagOpening">) {
  const { node, schema } = props;
  const views = useContributions(ViewPoint);
  const opening = useMemo(() => {
    const host = currentService(BrowserHostService);
    if (node === undefined || host === undefined) return null;
    return tagOpeningOf(node, host.viewCatalog(), views, (id) => schema.get(id));
  }, [node, schema, views]);
  return <ResolvedNodeTagChips {...props} opening={opening} />;
}

/**
 * A node's own tag pills wired to explicit graph, follow and remove bindings:
 * shared by `TagChipGroup` (when given `node`) and `NodeTextHost` (which also
 * runs in standalone stories without a host). When a caller such as
 * `NodeBlock` already resolved `tagOpeningOf`, it passes `tagOpening` so the
 * pills reuse it without subscribing to `ViewPoint` or resolving a second time.
 */
export function BoundNodeTagChips(props: BoundNodeTagChipsProps) {
  if (props.tags.length === 0) return null;
  if (props.tagOpening !== undefined || props.node === undefined) {
    return <ResolvedNodeTagChips {...props} opening={props.tagOpening ?? null} />;
  }
  return <ResolvingNodeTagChips {...props} />;
}

/** Host-connected editing pills for `TagChipGroup` when given `node`. */
function ConnectedNodeTagChips({
  node,
}: {
  readonly node: Pick<OutlineNode, "id" | "props" | "tags">;
}) {
  const { schema, isVirtual } = useGraphRead();
  const follow = useFollow();
  return (
    <BoundNodeTagChips
      nodeId={node.id}
      node={node}
      tags={node.tags}
      schema={schema}
      isVirtual={isVirtual}
      onFollow={follow}
      onRemoveTag={(tagId) => {
        void browserHost().writes.removeTag(node.id, tagId);
      }}
    />
  );
}
