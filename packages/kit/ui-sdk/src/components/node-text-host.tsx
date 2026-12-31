import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { writeHelp } from "../lib/refusal";
import { cn } from "../lib/cn";
import { putFlavours } from "../lib/copy";
import { ingestedOf, type IngestPort } from "../lib/ingest";
import { textFlavours } from "../lib/text-copy";
import { isCompositionKey } from "../lib/keychord";
import { matchesChord, TEXT_HISTORY_CHORD } from "@kb/keybindings";
import { KB_TEXT_CLASS } from "../lib/md-inline";
import { browserHost, keepEditing } from "../host";
import {
  getCaretSerializedOffset,
  insertAtSelection,
  KB_REF_ID_ATTR,
  readInlineInput,
  renderInlineMarkdown,
  selectedSpan,
  serializeEditable,
  setCaretSerializedOffset,
  type RefLook,
} from "../lib/md-edit.ts";
import { routePointerClick, type Follow } from "../lib/follow";
import type { OpenTrigger, TextTrigger, TriggerPick } from "../lib/text-triggers";
import type { RefState } from "@kb/model";
import { rowTextReadOnlyReason, shownNode, shownNodeId } from "../lib/contextual-ref";
import { refLookOf } from "../lib/ref-look";
import { refStateLook } from "../lib/ref-state";
import type { SchemaIndex } from "../lib/schema";
import type { TagOpening } from "../lib/tag-opening";
import type { NodeMap, TagBadge } from "../lib/types";
import type { PageWrites } from "../lib/page-writes";
import type { CaretSpot } from "../lib/text-history";
import { InlineMarkdown } from "./md-view";
import { Reveal } from "./reveal";
import { useRevealMarkup } from "./use-reveal-markup";
import { useShareText } from "../lib/edited-text";
import { useTextHistory } from "./use-text-history";
import { useTextTriggers } from "./use-text-triggers";
import { nearestOffsetForX, offsetFromPoint } from "../lib/caret";
import { BoundNodeTagChips } from "./tag-chip";

/** Where a caret placement puts the caret: an offset, the end, or a column to keep. */
export type CaretAt = number | "end" | { x: number; line?: "first" | "last" };

/**
 * A one-shot request for the text host mounted in `instanceKey` to place its
 * caret, and to put `insert` in there as typing it would: the character that
 * opened the row (typing over a selected row). The host is the one writer of
 * the text it edits, so what a gesture types reaches the row through it.
 */
export interface CaretIntent {
  instanceKey: string;
  at: CaretAt;
  insert?: string;
}

/**
 * Everything the host needs that is not its view props: its reads of the
 * graph and of the caret hand-off, and its gestures. A surface takes it from
 * `useNodeTextBindingThrough` (`node-text-port.ts`), never piece by piece.
 */
export interface NodeTextHostBinding {
  nodes: NodeMap;
  /** What a reference's target resolves against (`rowTextReadOnlyReason`). */
  schema: SchemaIndex;
  /** Whether a node is served from its source file, so its text is changed there (`rowTextReadOnlyReason`). */
  isVirtual: (id: string) => boolean;
  pendingCaret: CaretIntent | null;
  /** Follow a pointer in the text (`useFollow`). */
  onFollow: Follow;
  consumeCaret: (instanceKey: string) => CaretIntent | null;
  placeCaret: (instanceKey: string, at: CaretAt) => void;
  registerTextHost: (instanceKey: string) => void;
  unregisterTextHost: (instanceKey: string) => void;
}

export interface NodeTextHostProps extends NodeTextHostBinding {
  nodeId: string;
  instanceKey?: string;
  content: string;
  isActive: boolean;
  tags: TagBadge[];
  /** Explicit local placement for non-outline hosts such as a page title. */
  initialCaret?: "end";
  /**
   * How the row is drawn while no one edits it, given its text as this host
   * draws it: a row view (DESIGN-UI.md → Row views), which places the text,
   * so pressing it still edits where it was pressed. Absent: the text.
   */
  display?: (text: ReactElement) => ReactNode;
  /**
   * The text drawn while no one edits the row, where it is not `content`:
   * the node's title (DESIGN-UI.md → Titles from fields). Editing shows
   * `content`, and pressing the drawn title edits at its end. Absent:
   * `content`.
   */
  shown?: string | undefined;
  /**
   * The state of the node the text is of, where the surface shows it by a
   * reference: while no one edits it, the text wears it (`refStateLook`).
   */
  state?: RefState;
  textClassName?: string;
  /** The surface may arrange the words and their controls together. Only the
   * text host knows which chips and lock belong to the text being edited. */
  renderLine?:
    | ((pieces: {
        words: (trailing: ReactNode, after?: ReactNode) => ReactNode;
        notice: ReactNode;
        pills: ReactNode;
      }) => ReactNode)
    | undefined;
  onBlur?: () => void;
  zoomTitleEditor?: boolean;
  onActivate: (cursorPos?: number) => void;
  /** A keystroke's text (`PageWrites.updateNodeContent`): the row's own text undo covers it. */
  onChange: (content: string) => void;
  /**
   * The text written whole, as a command writes it (`PageWrites.setNodeText`):
   * what a pick leaves in the text it was laid into (`over`), written with
   * the pick's own write as one, through the writes of that one write
   * (`writes`).
   */
  writeText: (content: string, over: string, writes: PageWrites) => Promise<unknown>;
  /**
   * The text as the graph holds it now, read from the node `writeText`
   * writes (null: none): what the row shows after a page undo or redo,
   * and what a pick is laid into.
   */
  readText: () => string | null;
  onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => void;
  /**
   * Where a paste or a drop into the text is offered (`lib/ingest`): the
   * surface's, which names the row. What it does not claim is the browser's.
   */
  ingest: IngestPort;
  /** The surface's writes: the text's node is the surface's to name (`shownNodeId`). */
  onRemoveTag: (tagId: string) => void;
  /** Pre-resolved `tagOpeningOf` when the row already computed it for row chrome. */
  tagOpening?: TagOpening | null | undefined;
  /**
   * The surface's own triggers, beside the `[[` every text has
   * (DESIGN-UI.md → Triggers in the text), first open first.
   */
  triggers?: readonly TextTrigger[] | undefined;
  /**
   * The references the surface shows open in place (DESIGN-UI.md →
   * Contextual references): their pills say so (`aria-expanded`).
   */
  openReferences?: ReadonlySet<string> | undefined;
}

/**
 * Put the caret where a placement asks, in the serialized text, and show the
 * markup it lands in. Returns the offset it took.
 */
function seatCaret(el: HTMLElement, at: CaretAt, length: number): number {
  let placed = at === "end" ? length : typeof at === "number" ? at : 0;
  setCaretSerializedOffset(el, placed);
  // Column preservation across vertical navigation (D11): nudge the caret to
  // the character whose visual x best matches the previous row.
  if (typeof at === "object") {
    const adjusted = nearestOffsetForX(el, at.x, at.line ?? "first");
    if (adjusted !== null) {
      setCaretSerializedOffset(el, adjusted);
      placed = adjusted;
    }
  }
  return placed;
}

function rebuildEditor(
  el: HTMLElement,
  content: string,
  refs: RefLook,
  caret: number | null,
): number | null {
  renderInlineMarkdown(el, content, refs);
  return caret === null ? null : seatCaret(el, Math.min(caret, content.length), content.length);
}

/** The text-history step a chord asks for: ⌘Z undoes, ⇧⌘Z redoes. */
function historyChord(e: React.KeyboardEvent): "undo" | "redo" | null {
  if (!matchesChord(e, TEXT_HISTORY_CHORD)) return null;
  return e.shiftKey ? "redo" : "undo";
}

/** A row drawn as its text alone: what the host shows while no row view draws it. */
const shownAsText = (text: ReactElement): ReactNode => text;

/**
 * Mark the pills of the references open in place, after every render:
 * the text is drawn by React at rest and by the editor while edited, and
 * either may have redrawn it.
 */
function useOpenPills(
  editorRef: React.RefObject<HTMLDivElement | null>,
  open: ReadonlySet<string> | undefined,
): void {
  useLayoutEffect(() => {
    const pills = editorRef.current?.querySelectorAll<HTMLElement>(`[${KB_REF_ID_ATTR}]`) ?? [];
    for (const pill of pills) {
      const id = pill.getAttribute(KB_REF_ID_ATTR) ?? "";
      if (open?.has(id) === true) pill.setAttribute("aria-expanded", "true");
      else pill.removeAttribute("aria-expanded");
    }
  });
}

const textLine: NonNullable<NodeTextHostProps["renderLine"]> = ({ words, notice, pills }) =>
  words(
    notice === null && pills === null ? null : (
      <>
        {notice !== null && (
          <Reveal by="node" touch="focus">
            {notice}
          </Reveal>
        )}
        {pills}
      </>
    ),
  );

export function NodeTextHost({
  nodeId,
  instanceKey,
  content,
  isActive,
  tags,
  initialCaret,
  display,
  shown = content,
  state: worn = "live",
  textClassName,
  renderLine = textLine,
  onBlur,
  zoomTitleEditor,
  onActivate,
  onChange,
  writeText,
  readText,
  onKeyDown,
  nodes,
  schema,
  isVirtual,
  pendingCaret,
  onFollow,
  consumeCaret,
  placeCaret,
  registerTextHost,
  unregisterTextHost,
  ingest,
  onRemoveTag,
  tagOpening,
  triggers: own,
  openReferences,
}: NodeTextHostProps) {
  /**
   * The row's one text element. It shows the same inline DOM whether the row
   * is being read or edited; editing makes it contentEditable and reveals the
   * markup of the segment under the caret.
   */
  const editorRef = useRef<HTMLDivElement>(null);
  const isComposing = useRef(false);
  const wasActive = useRef(false);
  /**
   * The last text this editor wrote that has not come back as `content` yet.
   * While one is pending, `content` is behind the DOM, not ahead of it.
   */
  const pendingEcho = useRef<string | null>(null);
  /** The text as last rendered: what tells an echo still to come from one that has. */
  const latest = useRef(content);
  useLayoutEffect(() => {
    latest.current = content;
  }, [content]);
  /** The caret intent this host has just taken: what it types goes in once the caret is seated. */
  const taken = useRef<CaretIntent | null>(null);
  const [cursor, setCursor] = useState(0);
  const node = nodes.get(nodeId);
  const targetId = node === undefined ? nodeId : shownNodeId(node);
  const targetNode = node === undefined ? schema.get(targetId) : shownNode(node, schema);
  const readOnlyReason = rowTextReadOnlyReason(nodeId, node, schema, isVirtual);
  /** How the text's references are inked, from the graph they point into. */
  const refs = refLookOf(schema);
  const readOnly = readOnlyReason !== null;
  const editing = isActive && !readOnly;
  /** Every write this editor makes goes through here (see `pendingEcho`). */
  const emit = useCallback(
    (text: string) => {
      if (text !== content) pendingEcho.current = text;
      onChange(text);
    },
    [content, onChange],
  );

  // The text's triggers open the one node picker; its keys run before the row's.
  const triggers = useTextTriggers({
    own,
    editing,
    text: content,
    cursor,
    nodes,
    nodeId,
    textNodeId: node === undefined ? nodeId : shownNodeId(node),
    anchorRef: editorRef,
    // A pick is laid in by `applyPick`, below: it runs on a key or a click, after render.
    apply: (made, span) => applyPick(made, span),
  });
  const resumeTriggers = triggers.resume;

  useLayoutEffect(() => {
    if (!isActive || instanceKey === undefined) return undefined;
    registerTextHost(instanceKey);
    return () => unregisterTextHost(instanceKey);
  }, [isActive, instanceKey, registerTextHost, unregisterTextHost]);

  useLayoutEffect(() => {
    const intent =
      instanceKey !== undefined && pendingCaret?.instanceKey === instanceKey ? pendingCaret : null;
    if (pendingEcho.current === content) pendingEcho.current = null;
    if (editing && editorRef.current) {
      const el = editorRef.current;
      const placement = intent?.at ?? (!wasActive.current ? initialCaret : undefined);

      // Build from the current node on activation and whenever the graph
      // changes it, such as when an attachment arrives. A pending local
      // echo still owns the DOM until its text is reflected in the graph.
      const movedOnItsOwn = pendingEcho.current === null && serializeEditable(el) !== content;
      if (!wasActive.current || movedOnItsOwn) {
        const previousCaret =
          placement === undefined && el.ownerDocument.activeElement === el
            ? getCaretSerializedOffset(el)
            : null;
        const caret = rebuildEditor(el, content, refs, previousCaret);
        if (caret !== null) setCursor(caret);
      }
      wasActive.current = true;

      if (placement === undefined) return;
      el.focus();
      const placedCursor = seatCaret(el, placement, content.length);
      setCursor(placedCursor);
      if (intent) taken.current = consumeCaret(intent.instanceKey);
      resumeTriggers();
    } else if (!editing) {
      wasActive.current = false;
      pendingEcho.current = null;
    }
  }, [
    editing,
    content,
    initialCaret,
    instanceKey,
    pendingCaret,
    consumeCaret,
    refs,
    resumeTriggers,
  ]);

  const restoreText = useCallback(
    (state: { text: string; caret: number }) => {
      setCursor(state.caret);
      emit(state.text);
    },
    [emit],
  );
  /**
   * The page's side of the row's history: its undo stacks, and its undo and
   * redo, the text then arriving as `content`, as `state` says or as the
   * page leaves it. A step that redraws the row elsewhere (an indent's
   * undo) leaves the row edited where it is drawn now (`keepEditing`).
   */
  const page = useMemo(
    () => ({
      history: () => browserHost().writes.history(),
      step: async (direction: "undo" | "redo", state: { text: string; caret: number } | null) => {
        if (state !== null) {
          setCursor(state.caret);
          pendingEcho.current = state.text === latest.current ? null : state.text;
        }
        const el = editorRef.current;
        const caret = state?.caret ?? (el === null ? 0 : getCaretSerializedOffset(el));
        const { writes } = browserHost();
        await (direction === "undo" ? writes.undo() : writes.redo());
        keepEditing(nodeId, caret);
        return readText();
      },
      follow: async (direction: "undo" | "redo", spot: CaretSpot) => {
        const host = browserHost();
        const stepped = await (direction === "undo" ? host.writes.undo() : host.writes.redo());
        if (!stepped) return false;
        if (spot.at === undefined) host.selectNode(spot.nodeId, spot.instanceKey, "restore");
        else host.activateNode(spot.nodeId, spot.at, spot.instanceKey, "restore");
        return true;
      },
    }),
    [nodeId, readText],
  );
  const textHistory = useTextHistory({
    row: nodeId,
    editorRef,
    editing,
    content,
    refs,
    onRestore: restoreText,
    page,
  });

  useRevealMarkup(editorRef, editing);
  useOpenPills(editorRef, openReferences);

  /**
   * Lay a pick into the text as the graph holds it now, unless the span has
   * changed or the node gone meanwhile: this host may be drawn no more, and
   * its own text old. A pick that consumes the row owns the write and focus.
   * Otherwise what it inserts replaces the trigger's span, the caret after
   * it, and the text and the pick's own write are written as one write of
   * the page's (`PageWrites.together`), one undo step, which the row's
   * history holds in its place, tied to the page's undo entry it made
   * (`recordPick`). The text typed before the pick has landed by then, so
   * the undo brings it back. A refused write leaves the text and the caret
   * as they were. A row left while the pick was worked out is drawn at rest
   * and the caret is elsewhere: it gets the text alone.
   */
  const applyPick = useCallback(
    async (made: TriggerPick | null | Promise<TriggerPick | null>, span: OpenTrigger) => {
      const was = content.slice(span.start, span.end);
      const pick = await made;
      const text = readText();
      if (pick === null || text?.slice(span.start, span.end) !== was) return;
      if ("consume" in pick) {
        await pick.consume();
        return;
      }
      const editor = () => (wasActive.current ? editorRef.current : null);
      const left = editor() === null;
      // Typed on past the trigger while the pick was worked out, the caret stays where it is.
      const caret = Math.max(span.end, getCaretSerializedOffset(editorRef.current));
      const before = { text, caret };
      const after = {
        text: text.slice(0, span.start) + pick.insert + text.slice(span.end),
        caret: caret + pick.insert.length - was.length,
      };
      const lay = (state: typeof after) => {
        const el = editor();
        if (el === null) return;
        pendingEcho.current = state.text === latest.current ? null : state.text;
        renderInlineMarkdown(el, state.text, refs);
        setCaretSerializedOffset(el, state.caret);
        setCursor(state.caret);
        if (instanceKey !== undefined) placeCaret(instanceKey, state.caret);
      };
      const { writes } = browserHost();
      const below = writes.history().undo.at(-1);
      lay(after);
      textHistory.shown(after);
      const landed = await writes.together(async (pickWrites) => {
        await writeText(after.text, text, pickWrites);
        await pick.write?.(pickWrites);
        return true;
      });
      if (landed === null) {
        textHistory.shown(before);
        lay(before);
        return;
      }
      const entry = writes.history().undo.at(-1);
      if (entry !== undefined && entry !== below) textHistory.recordPick(before, after, entry);
      if (!left) pick.landed?.();
    },
    [content, instanceKey, placeCaret, readText, refs, textHistory, writeText],
  );

  const handleInput = useCallback(() => {
    const el = editorRef.current;
    if (el && !isComposing.current) {
      const { text, caret } = readInlineInput(el, refs);
      setCursor(caret);
      resumeTriggers();
      emit(text);
    }
  }, [emit, refs, resumeTriggers]);

  const handleClick = useCallback(
    (e: React.MouseEvent) => {
      // A reference navigates and a link or player keeps its click, in both
      // states; everything else is a click into the text.
      if (routePointerClick(e, onFollow)) return;
      if (!isActive) {
        // F16: caret at click, not at end. The text is already the tree the
        // editor edits, so the point under the click is the offset to edit at.
        // A drawn title is not the text it edits: no point in it is an offset.
        let at = content.length;
        const host = editorRef.current;
        if (host && shown === content) {
          const probed = offsetFromPoint(host, e.clientX, e.clientY);
          if (probed !== null) at = Math.max(0, Math.min(probed, content.length));
        }
        onActivate(at);
      }
      e.stopPropagation();
    },
    [isActive, onActivate, onFollow, content, shown],
  );

  /** Text a gesture brings (a paste, a drop, a caret intent), put in at the caret and read back as typing is. */
  const insertText = useCallback(
    (text: string) => {
      const el = editorRef.current;
      if (el && insertAtSelection(el, text)) handleInput();
    },
    [handleInput],
  );

  // After the row's history has begun, so the first undo takes the character back.
  useLayoutEffect(() => {
    const typed = taken.current?.insert;
    taken.current = null;
    if (typed !== undefined) insertText(typed);
  });

  useShareText({
    editorRef,
    editing,
    text: content,
    instanceKey: zoomTitleEditor === true ? undefined : instanceKey,
    triggers,
    history: textHistory,
    read: handleInput,
  });

  const handleDragOver = useCallback(
    (e: React.DragEvent) => {
      if (!ingest.accepts("drop", [...e.dataTransfer.types])) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = "copy";
    },
    [ingest],
  );

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      if (!ingest.offer(ingestedOf("drop", e.dataTransfer), insertText)) return;
      e.preventDefault();
      e.stopPropagation();
    },
    [ingest, insertText],
  );

  const handlePaste = useCallback(
    (e: React.ClipboardEvent) => {
      if (!ingest.offer(ingestedOf("paste", e.clipboardData), insertText)) return;
      e.preventDefault();
      e.stopPropagation();
    },
    [ingest, insertText],
  );

  /**
   * A text selection copied: its source as words, rich text and itself; a
   * cut then takes it out as typing would, through the one insertion.
   */
  const copySelection = useCallback(
    (e: React.ClipboardEvent, cut: boolean) => {
      const el = editorRef.current;
      const span = el === null ? null : selectedSpan(el);
      if (el === null || span === null) return;
      const source = serializeEditable(el).slice(span.start, span.end);
      putFlavours(
        e.clipboardData,
        textFlavours(source, (id) => schema.get(id)),
      );
      e.preventDefault();
      e.stopPropagation();
      if (cut) insertText("");
    },
    [insertText, schema],
  );

  const handleCompositionStart = useCallback(() => {
    isComposing.current = true;
  }, []);

  const handleCompositionEnd = useCallback(() => {
    isComposing.current = false;
    handleInput();
  }, [handleInput]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (isCompositionKey(e.nativeEvent, isComposing.current)) return;

      // Text undo is the row's own: native undo cannot follow a rebuilt tree.
      const history = historyChord(e);
      if (history !== null) {
        e.preventDefault();
        textHistory.step(history);
        return;
      }

      if (triggers.keyDown(e)) return;

      setCursor(getCaretSerializedOffset(editorRef.current));
      onKeyDown(e);
    },
    [triggers, onKeyDown, textHistory],
  );

  const { attrs, said } = refStateLook(worn, shown);
  const notice = editing ? null : (writeHelp()?.mark(nodeId, undefined, readOnlyReason) ?? null);
  const pills =
    tags.length === 0 ? null : (
      <BoundNodeTagChips
        nodeId={targetId}
        node={targetNode}
        tags={tags}
        schema={schema}
        isVirtual={isVirtual}
        onFollow={onFollow}
        onRemoveTag={onRemoveTag}
        tagOpening={tagOpening}
      />
    );
  const words = (end: ReactNode, after: ReactNode = null) => {
    // Reading and editing need the same line box. Otherwise blur can
    // move the field before a tap on its value reaches it.
    const textClass = cn(
      KB_TEXT_CLASS,
      "kb-text-row kb-md-view min-h-6 min-w-0 outline-none text-foreground",
      textClassName,
      after !== null && "inline",
    );

    return (
      <div
        className={cn(
          "relative min-h-6 min-w-0 flex-1",
          after !== null && "kb-text-beside leading-(--kb-text-line)",
        )}
        onClick={handleClick}
        onDragOver={handleDragOver}
        onDrop={handleDrop}
      >
        {/*
          Trailing chrome is a float, and a float can only displace line boxes
          that follow it — so it must come first in source order. This is what
          gives Tana's behaviour: the pill shortens the first line and every
          later line runs full width. As a flex sibling it narrowed all of them.
        */}
        {end !== null && end !== undefined && (
          <span
            className="kb-text-trailing flex flex-wrap items-center justify-end gap-x-1.5"
            data-node-trailing="true"
          >
            {end}
          </span>
        )}

        {editing ? (
          <div
            ref={editorRef}
            key="edit"
            className={cn(textClass, "editable caret-foreground/70")}
            contentEditable
            suppressContentEditableWarning
            onInput={handleInput}
            onKeyDown={handleKeyDown}
            onKeyUp={() => setCursor(getCaretSerializedOffset(editorRef.current))}
            onCompositionStart={handleCompositionStart}
            onCompositionEnd={handleCompositionEnd}
            onPaste={handlePaste}
            onCopy={(e) => copySelection(e, false)}
            onCut={(e) => copySelection(e, true)}
            onBlur={onBlur}
            role="textbox"
            data-zoom-title-editor={zoomTitleEditor === true ? "true" : undefined}
          />
        ) : (
          (display ?? shownAsText)(
            // The same element and tree, owned by React while nothing edits it.
            <div ref={editorRef} key="view" className={textClass} role="presentation" {...attrs}>
              {shown ? <InlineMarkdown text={shown} refs={refs} /> : "\u200B"}
              {said !== "" && <span className="sr-only">{said}</span>}
            </div>,
          )
        )}

        {after !== null && (
          <>
            {" "}
            <span
              className="kb-text-after inline-flex max-w-full not-has-[.kb-description-short]:flex-wrap items-start align-top empty:hidden"
              onClick={(e) => e.stopPropagation()}
            >
              {after}
            </span>
          </>
        )}
        {triggers.list}
      </div>
    );
  };
  return renderLine({ words, notice, pills });
}
