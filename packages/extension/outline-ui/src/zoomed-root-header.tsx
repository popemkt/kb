import { useCallback, useEffect, useRef } from "react";
import {
  asInstance,
  cn,
  focusPage,
  getCaretSerializedOffset,
  MD_FROM_ATTR,
  MdDocument,
  rowIsDocument,
  useFollow,
  useGraphRead,
  nodeTagColors,
  OptionChip,
  Reveal,
  menuAnchor,
  nameIn,
  OutlineLine,
  pageTitleInstanceKey,
  type OutlineNode,
  routePointerClick,
  InlineMarkdown,
  refLookOf,
  rowName,
  rowTitle,
  rowTextReadOnlyReason,
  schemaOf,
  TagChipGroup,
  UNTAGGED_COLOR,
  useOpenNode,
  usePageGraph,
  currentKeymap,
  keyChordEvent,
} from "@kb/ui-sdk";
import { isQueryNode } from "@kb/model";
import { SELECTION_CONTEXT_ID } from "@kb/outline";
import { projectsRows, type FrameViewKey } from "@kb/views";
import { DescriptionLine } from "./description-line";
import { useDescriptionShown } from "./description-state";
import { FieldsSection } from "./fields-section";
import { ViewToolbar } from "./view-toolbar";
import { NodeContent } from "./node-content";
import { useOutlineStore } from "./outline.store";
import { createFirstChild } from "./editing-writes";
import { applyEditingIntent } from "./editing-intents";
import { rowAfter } from "./row-after";
import { applySelectionAction } from "./selection-actions";
import { mapPageKey } from "./selection-keymap";
import { takesRows } from "./takes-rows";
import { useOutlineHost } from "./outline-host";

/**
 * D13: everything is a node — the zoomed page title edits in place with
 * header typography, a system node's too: its label is the person's. Only
 * what the row rule refuses (`rowTextReadOnlyReason`) stays read-only.
 */
function EditableTitle({
  node,
  onEnter,
}: {
  node: OutlineNode;
  /** What Enter does after it ends the edit: open a first row, on a page that takes rows. */
  onEnter?: (() => void) | undefined;
}) {
  const schema = usePageGraph(schemaOf);
  const { isVirtual } = useGraphRead();
  // The same text channel as a row: what it shows and whether it can be
  // written are the row rules (`lib/contextual-ref`), not a second copy.
  const readOnlyReason = rowTextReadOnlyReason(node.id, node, schema, isVirtual);
  // At rest the title is the row's display text, rich: what a row draws at
  // rest, its references as pills (DESIGN.md → Display text).
  const title = rowTitle(node, schema);
  const name = rowName(node, schema);
  // A markdown document fills the title's place: read whole, edited as written.
  const isDocument = rowIsDocument(node, schema);
  const follow = useFollow();
  // Its edit is the page editor's, as a row's is: activated under its own
  // instance, so the page (and every backdrop reading `editing()`) knows the
  // owner is typing, and ended when that instance stops being the active one.
  const host = useOutlineHost();
  const key = pageTitleInstanceKey(node.id, host);
  const editing = useOutlineStore((s) => s.activeInstanceKey === key);
  const startEditing = useCallback(
    (at: number | "end" = "end") => {
      const store = useOutlineStore.getState();
      store.activateNode(node.id, undefined, key);
      store.placeCaret(key, at);
    },
    [node.id, key],
  );
  const commit = useCallback(() => {
    const store = useOutlineStore.getState();
    if (store.activeInstanceKey === key) store.deactivateNode();
  }, [key]);

  // The title selected is the page's node selected, in this pane: it holds
  // the keyboard, so Enter edits it and the page's keys act from it. Opening
  // a node from ⌘K selects it in the pane it opened in, and the title takes
  // the keyboard as that pane draws it (DESIGN-UI.md → Node pages).
  const selected = useOutlineStore(
    (s) => s.selectedInstanceKey === key && s.activeInstanceKey === null,
  );
  const restingTitle = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selected) restingTitle.current?.focus({ preventScroll: true });
  }, [selected]);

  if (readOnlyReason !== null) return <ReadOnlyTitle title={title} reason={readOnlyReason} />;

  if (editing) {
    return (
      <NodeContent
        node={node}
        instanceKey={key}
        isActive
        tags={[]}
        initialCaret="end"
        textClassName={
          isDocument ? DOCUMENT_SOURCE_CLASS : cn(TITLE_CLASS, "rounded-sm text-foreground/90")
        }
        onActivate={() => undefined}
        onBlur={commit}
        zoomTitleEditor
        onKeyDown={(e) => {
          e.stopPropagation();
          if (isDocument) documentSourceKey(e, node.id, key, commit);
          else titleEditKey(e, commit, onEnter);
        }}
      />
    );
  }

  if (isDocument) {
    return (
      <RestingDocument
        node={node}
        name={name}
        instanceKey={key}
        restingRef={restingTitle}
        onEdit={startEditing}
        onOtherKey={(e) => restingTitleKey(e, node.id, host)}
      />
    );
  }

  return (
    <div
      ref={restingTitle}
      role="button"
      tabIndex={0}
      onClick={(e) => {
        // A reference in the title is followed, as in a row; the rest edits.
        if (routePointerClick(e, follow)) return;
        e.stopPropagation();
        startEditing();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          startEditing();
        } else restingTitleKey(e, node.id, host);
      }}
      className={cn(
        TITLE_CLASS,
        "cursor-text text-foreground/90",
        "rounded-sm transition-colors duration-100 hover:text-foreground",
        !title && 'empty:before:content-["Untitled"]',
      )}
      data-zoom-title="true"
      data-instance-key={key}
    >
      {title ? <InlineMarkdown text={title} refs={refLookOf(schema)} /> : <br />}
    </div>
  );
}

/** A title the row rule refuses to write: drawn as the page's, followed but not edited. */
function ReadOnlyTitle({ title, reason }: { title: string; reason: string }) {
  const schema = usePageGraph(schemaOf);
  const follow = useFollow();
  return (
    <h1
      title={reason}
      className={cn(TITLE_CLASS, "text-foreground/60")}
      data-zoom-title-readonly="true"
      onClick={(e) => routePointerClick(e, follow)}
    >
      {title ? <InlineMarkdown text={title} refs={refLookOf(schema)} /> : "Untitled"}
    </h1>
  );
}

/**
 * A markdown document at rest, in the title's place: read whole, named by its
 * derived title. A click edits the source with the caret at the block it
 * landed in; Enter on the focused document edits it from the end.
 */
function RestingDocument({
  node,
  name,
  instanceKey,
  restingRef,
  onEdit,
  onOtherKey,
}: {
  node: OutlineNode;
  name: string;
  instanceKey: string;
  restingRef: React.RefObject<HTMLDivElement | null>;
  onEdit: (at?: number | "end") => void;
  onOtherKey: (e: React.KeyboardEvent) => void;
}) {
  const schema = usePageGraph(schemaOf);
  const follow = useFollow();
  return (
    <div
      ref={restingRef}
      role="article"
      aria-label={name || "Untitled"}
      tabIndex={0}
      className="min-w-0 cursor-text py-1 text-foreground/85 outline-none"
      data-zoom-title="true"
      data-instance-key={instanceKey}
      data-zoom-document="true"
      onClick={(e) => {
        // A reference or a link is followed, folded metadata opens; the rest
        // edits the source.
        if (routePointerClick(e, follow)) return;
        const target = asInstance(e.target, Element);
        if (target !== undefined && target.closest("summary, a") !== null) return;
        e.stopPropagation();
        const from = Number(target?.closest(`[${MD_FROM_ATTR}]`)?.getAttribute(MD_FROM_ATTR));
        onEdit(Number.isFinite(from) ? from : "end");
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" && e.target === e.currentTarget) {
          e.preventDefault();
          onEdit();
        } else onOtherKey(e);
      }}
    >
      <MdDocument text={node.text} onFollow={follow} refs={refLookOf(schema)} />
    </div>
  );
}

/**
 * The page heading wraps, every line of it, in view and in edit alike: it is
 * row text (`kb-text-row`, pre-wrap) at the title step. Truncation belongs to
 * the places that are short of room — breadcrumbs, the sidebar — which keep
 * the full text in a tooltip. It owns its line (DESIGN-UI.md → Outline
 * layout, the page's title): nothing sits beside it, so it wraps only where
 * the column ends. Its text starts on the text column, as a row's does.
 */
const TITLE_CLASS = cn(
  "kb-display kb-text-row min-h-9 min-w-0 py-1",
  "text-title font-semibold leading-[1.4]",
);

/**
 * A document's source while it is edited: the text as written, in the mono
 * face so a table's pipes and a diagram's columns line up as they will in a
 * file, at the UI step rather than the title's.
 */
const DOCUMENT_SOURCE_CLASS =
  "kb-text-row min-h-9 min-w-0 rounded-sm py-1 font-mono text-ui text-foreground/90";

/**
 * A key in a document's source: Enter is a line break, as in any text
 * editor (the row's soft break, which Shift+Enter is in a row), and
 * ⌘/Ctrl+Enter or Escape ends the edit. Every other key is the text's own.
 */
function documentSourceKey(
  e: React.KeyboardEvent<HTMLDivElement>,
  nodeId: string,
  instanceKey: string,
  end: () => void,
): void {
  if (e.key === "Escape" || (e.key === "Enter" && (e.metaKey || e.ctrlKey))) {
    e.preventDefault();
    end();
    return;
  }
  if (e.key !== "Enter" || e.altKey) return;
  e.preventDefault();
  const editor = e.currentTarget;
  const cursor = getCaretSerializedOffset(editor);
  applyEditingIntent({ type: "softBreak", nodeId, instanceKey, cursor }, editor);
}

/** The title's own keys while it is edited: Enter ends the edit and goes on to `onEnter`, Escape ends it. */
function titleEditKey(e: React.KeyboardEvent, end: () => void, onEnter?: () => void): void {
  const enter = e.key === "Enter" && !e.shiftKey;
  if (!enter && e.key !== "Escape") return;
  e.preventDefault();
  end();
  if (enter) onEnter?.();
}

/**
 * A key on the resting title of page `pageId`, drawn by outline host `host`:
 * down selects the page's first row, Escape leaves the title for the page,
 * and zooming out goes to the page above.
 */
function restingTitleKey(e: React.KeyboardEvent, pageId: string, host: string): void {
  if (e.target !== e.currentTarget) return;
  if (e.key === "Escape") {
    const column = e.currentTarget.closest<HTMLElement>("[data-page-keyboard]");
    if (column === null) return;
    e.preventDefault();
    useOutlineStore.getState().selectNode(null);
    focusPage(column);
    return;
  }
  const titleKey = pageTitleInstanceKey(pageId, host);
  const page = {
    titleKey,
    restingRow: () => rowAfter(titleKey, pageId, host),
    lastRow: () => null,
    takesRows: false,
  };
  const step = mapPageKey(keyChordEvent(e.nativeEvent), page, currentKeymap(SELECTION_CONTEXT_ID));
  if (step === null || step.type === "write") return;
  e.preventDefault();
  applySelectionAction(step);
}

/**
 * Who seeds the page's node, when the graph says (`GraphRead.ownerOf`): its
 * owner's node, drawn as a chip for a node is and followed as a reference is.
 * What the owner ships of the node stays as it shipped it; the label, a
 * person's children and fields, and its settings are the person's.
 */
function useOwner(id: string) {
  // The owner is named as a ref value is, against the whole graph: a scope
  // that lists this node need not list the family that seeds it.
  const { ownerOf, schema } = useGraphRead();
  const follow = useFollow();
  const ownerId = ownerOf(id);
  const owner = ownerId === null ? undefined : schema.get(ownerId);
  if (owner === undefined) return null;
  return (
    <div
      className="flex items-center gap-1 text-meta text-muted-foreground"
      role="presentation"
      data-owned-by={owner.id}
      onClick={(e) => {
        routePointerClick(e, follow);
      }}
    >
      <span>Owned by</span>
      <OptionChip
        id={owner.id}
        label={nameIn(schema, owner.id) || owner.id}
        color={nodeTagColors(owner)[0] ?? UNTAGGED_COLOR}
      />
    </div>
  );
}

/**
 * The page's head, under its space (DESIGN-UI.md → Outline layout, the
 * page's title): the title, its tags and owner, and its view control, each
 * a line of the outline at depth 0 with an empty glyph column, so each
 * starts on the text column the page's rows start on. Its fields follow as
 * depth-0 field rows (DESIGN-RESKIN §1.5).
 */
export function ZoomedRootHeader({
  node,
  view,
}: {
  readonly node: OutlineNode;
  /** The view the node shows its children in, as its host resolved it (`frameViewOf`). */
  readonly view: FrameViewKey | null;
}) {
  const zoomTo = useOpenNode();
  const isList = !projectsRows(view);
  // A query page's control holds its query, one click away: never behind the gear.
  const tucked = isList && !isQueryNode(node);
  const owner = useOwner(node.id);
  const titleKey = pageTitleInstanceKey(node.id, useOutlineHost());
  const described = useDescriptionShown(node.id, titleKey);

  return (
    <div
      className="zoomed-root-header group/header pb-2"
      data-zoomed-root-header="true"
      data-frame-id={node.id}
    >
      {/* Under the head's space (`PageBackdrop`, the outline editor's), whose backdrop reaches behind it. */}
      <OutlineLine
        depth={0}
        text={
          <EditableTitle
            node={node}
            onEnter={takesRows(node, view) ? () => void createFirstChild(node.id) : undefined}
          />
        }
        {...menuAnchor(titleKey)}
      />

      {/* Its description, under the title: no line when it has none. */}
      {described && (
        <OutlineLine
          depth={0}
          className="pb-1"
          text={<DescriptionLine rowId={node.id} nodeId={node.id} instanceKey={titleKey} />}
        />
      )}

      {/* Its tags and its owner: no line when it has neither. */}
      {(node.tags.length > 0 || owner !== null) && (
        <OutlineLine
          depth={0}
          textClassName="flex flex-wrap items-center gap-x-3 gap-y-1 pb-1"
          text={
            <>
              {node.tags.length > 0 && (
                <TagChipGroup
                  tags={node.tags}
                  onTagClick={(tag, e) => {
                    e.stopPropagation();
                    zoomTo(tag.id);
                  }}
                />
              )}
              {owner}
            </>
          }
        />
      )}

      {/* Its view control, on a line of its own. A list page keeps it quiet,
          one gear that shows on hover or keyboard focus and stays while
          something it opened is open; a query's shows its toolbar, whose
          Query button opens the builder, and a projected view shows its
          toolbar outright. The toolbar's width is its line's
          (`@container/viewbar`): narrow, its views show glyphs only. */}
      <OutlineLine
        depth={0}
        textClassName="@container/viewbar"
        text={
          <Reveal
            by={isList ? "header" : null}
            touch="rest"
            className="flex min-h-6 max-w-full"
            data-view-control="true"
          >
            <ViewToolbar frameId={node.id} view={view} tucked={tucked} />
          </Reveal>
        }
      />

      {/* The page's fields are the title instance's, so the keyboard leaving
          the title, or its description, finds them, and leaves them for it. */}
      <FieldsSection nodeId={node.id} depth={-1} instanceKey={titleKey} />
    </div>
  );
}
