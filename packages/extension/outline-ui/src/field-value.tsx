import {
  asInstance,
  browserHost,
  Bullet,
  bulletClickIntent,
  cn,
  getCaretSerializedOffset,
  INLINE_TEXT_CLASSES,
  InlineMarkdown,
  insertLineBreak,
  composingAfter,
  isCompositionKey,
  KB_REF_ID_ATTR,
  KB_TEXT_CLASS,
  NodeRow,
  nodeTarget,
  offsetFromPoint,
  OptionChip,
  useOptionPreview,
  optionColorOf,
  readInlineInput,
  RefName,
  refLookOf,
  renderInlineMarkdown,
  serializeEditable,
  setCaretSerializedOffset,
  TAG_PALETTE,
  textOr,
  CheckMark,
  TagChipGroup,
  useDraftHistory,
  useRevealMarkup,
  useShareText,
  useTextTriggers,
  type EditHandle,
  type Follow,
  type FollowTarget,
  type NodeMap,
  type OpenTrigger,
  type OutlineNode,
  type RefLook,
  type RejectedInput,
  type TriggerPick,
  type ValueSurfaceProps,
  nameIn,
  refNameIn,
  refStateIn,
  HANGING_GLYPH,
  useRowTab,
} from "@kb/ui-sdk";
import { useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import type { RefState } from "@kb/model";
import { WarningIcon } from "@phosphor-icons/react";
import { FieldPicker } from "./field-picker";
import { dayFormat, instantFormat, type CalendarFormat } from "./date-display";
import { formatNumber } from "./number-format";
import { urlLabel } from "./url-label";
import { DateEditor } from "./date-editor";
import { useValueAnchor } from "./value-anchor";

const editableClass = cn("flex-1 outline-none rounded-sm px-1", KB_TEXT_CLASS);

/**
 * What a caret surface shows at rest: text's inline markdown, a url's link,
 * a number grouped in the locale's separators, or a secret's reference as a
 * code chip. A reference is never a key, and what a secret slot refused
 * (perhaps a pasted key) is never shown back: it rests masked, and the next
 * edit starts from the stored reference.
 */
type CaretDisplay = "markdown" | "link" | "number" | "reference";

/** What a secret slot shows for input it refused: a mask, never the input. */
const REFUSED_SECRET = "••••••••";

/**
 * A value that is text, edited in place by the same live preview node text
 * uses (DESIGN-UI.md → Node text is one surface): at rest the value is its
 * inline tree, and editing makes that tree contentEditable with the caret
 * where the click landed and the markup under the caret revealed. Typing is
 * read back through `readInlineInput`, so `**b**`, links and `[[ref]]` pills
 * format and follow exactly as they do in node text. A url and a number are
 * the same surface with a plain display: the url is a link at rest, and
 * neither has formatting to reveal.
 *
 * Text the kind cannot read is never dropped: the slot keeps it (`rejected`),
 * this shows it marked with the reason, and the next edit starts from it.
 */
function CaretValue({
  value,
  blank,
  editing,
  caretAt,
  seed,
  spec,
  rejected,
  onEnd,
  handleRef,
  placeholder,
  context,
  field,
  display: shownAs,
}: Omit<ValueSurfaceProps, "display"> & { display: CaretDisplay }) {
  // A text value's references are inked like node text's (`RefLook`).
  const refs = refLookOf(context.schema);
  const viewRef = useRef<HTMLDivElement>(null);
  const editRef = useRef<HTMLDivElement>(null);
  const stored = spec.text(value);
  const secret = shownAs === "reference";
  // A secret slot's refused input is never kept as text to show or edit from.
  const text = secret ? stored : (rejected?.text ?? stored);

  useLayoutEffect(() => {
    const el = editRef.current;
    if (!editing || el === null) return;
    const start = seed ?? text;
    renderCaretText(el, start, shownAs, refs);
    el.focus();
    setCaretSerializedOffset(
      el,
      caretAt === "end" || seed !== undefined ? start.length : Math.min(caretAt, start.length),
    );
    // Entering is the only time the DOM is built from `text`: while editing,
    // the DOM is the text.
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- rebuilt on entry only
  }, [editing]);

  useCaretHandle({ handleRef, editRef, viewRef, stored, shownAs, refs, parse: spec.parse });

  const finish = () => {
    const next = editRef.current === null ? text : serializeEditable(editRef.current);
    if (next === stored) onEnd();
    else onEnd(spec.parse(next), next);
  };

  const showEmpty = blank && !text;
  const tone =
    rejected !== null
      ? "text-warning underline decoration-wavy decoration-warning/50 underline-offset-2"
      : "text-muted-foreground";
  const textClass = cn(
    editableClass,
    "kb-md-view kb-text-row min-w-0 cursor-text",
    shownAs === "number" && "tabular-nums",
    tone,
  );

  return (
    <div className="flex min-w-0 flex-1 items-start">
      {editing ? (
        <CaretEditor
          editRef={editRef}
          draft={seed ?? text}
          placeholder={placeholder}
          className={cn(textClass, "editable")}
          refs={shownAs === "markdown" ? refs : null}
          nodes={context.outline}
          holder={field.holder}
          onFinish={finish}
          onPaste={(e) => {
            // A link pasted into an empty url slot is the whole gesture.
            const pasted = e.clipboardData.getData("text/plain").trim();
            if (shownAs !== "link" || !showEmpty || pasted === "" || /\n/.test(pasted)) return;
            e.preventDefault();
            onEnd(spec.parse(pasted), pasted);
          }}
        />
      ) : (
        <CaretRest
          viewRef={viewRef}
          className={cn(textClass, showEmpty && "empty-placeholder")}
          text={restText(shownAs, value, showEmpty ? null : text, rejected !== null)}
          href={shownAs === "link" && rejected === null ? spec.follow(value) : null}
          markdown={shownAs === "markdown" && rejected === null}
          chip={secret && rejected === null}
          refs={refs}
          rejected={rejected}
        />
      )}
    </div>
  );
}

/**
 * What a caret value shows at rest: nothing while unset (`text` null), a
 * mask for input a secret slot refused, a number grouped, else the text.
 */
function restText(
  shownAs: CaretDisplay,
  value: ValueSurfaceProps["value"],
  text: string | null,
  refused: boolean,
): string | null {
  if (shownAs === "reference" && refused) return REFUSED_SECRET;
  if (text === null) return null;
  if (shownAs === "number" && !refused && value.t === "num") return formatNumber(value.v);
  return text;
}

/**
 * Build a caret editor's tree: text is its inline markdown, and a url or a
 * number its plain string — a url's `_`, `*` or bare `https://` is its own,
 * not markup, and a number has none.
 */
function renderCaretText(
  el: HTMLElement,
  text: string,
  shownAs: CaretDisplay,
  refs: RefLook,
): void {
  if (shownAs === "markdown") renderInlineMarkdown(el, text, refs);
  else el.textContent = text;
}

/** A caret value's side of the slot's keymap (`EditHandle`), over its two elements. */
function useCaretHandle({
  handleRef,
  editRef,
  viewRef,
  stored,
  shownAs,
  refs,
  parse,
}: {
  handleRef: React.Ref<EditHandle>;
  editRef: React.RefObject<HTMLDivElement | null>;
  viewRef: React.RefObject<HTMLDivElement | null>;
  stored: string;
  shownAs: CaretDisplay;
  refs: RefLook;
  parse: ValueSurfaceProps["spec"]["parse"];
}) {
  useImperativeHandle(
    handleRef,
    () => ({
      commit: () => editRef.current?.blur(),
      cancel: () => {
        if (editRef.current) renderCaretText(editRef.current, stored, shownAs, refs);
        editRef.current?.blur();
      },
      softBreak: () => {
        if (editRef.current !== null && shownAs === "markdown") insertLineBreak(editRef.current);
      },
      draft: () => {
        if (editRef.current === null || shownAs === "reference") return null;
        const typed = serializeEditable(editRef.current);
        return typed === stored ? null : typed;
      },
      refusal: () => {
        const text = editRef.current === null ? stored : serializeEditable(editRef.current);
        if (text === stored || text.trim() === "") return null;
        const parsed = parse(text);
        return parsed.ok ? null : { text, reason: parsed.reason };
      },
      caret: () => {
        const el = editRef.current;
        if (el === null) return null;
        return { at: getCaretSerializedOffset(el), length: serializeEditable(el).length };
      },
      atEnd: () => {
        const el = editRef.current;
        if (el === null) return false;
        const typed = serializeEditable(el);
        return typed.trim() !== "" && getCaretSerializedOffset(el) >= typed.length;
      },
      caretAtPoint: (x, y) => {
        // Only a surface whose rest tree is its edit tree can map a point to
        // an offset; a url's short label and a grouped number are not the
        // text they edit.
        const el = viewRef.current;
        if (el === null || shownAs === "link" || shownAs === "number") return "end";
        return offsetFromPoint(el, x, y) ?? "end";
      },
    }),
    [editRef, viewRef, stored, shownAs, refs, parse],
  );
}

/**
 * The value as it is being typed: its text and caret, which the triggers
 * read, its own steps, and how a pick is laid into it.
 */
function useDraft(
  editRef: React.RefObject<HTMLDivElement | null>,
  draft: string,
  refs: RefLook | null,
) {
  const [typed, setTyped] = useState({ text: draft, caret: draft.length });
  const history = useDraftHistory({
    editorRef: editRef,
    editing: refs !== null,
    draft: typed,
    refs,
    onRestore: setTyped,
  });
  const take = (state: typeof typed, pick?: "pick") => {
    history.record(state, pick);
    setTyped((was) => (was.text === state.text && was.caret === state.caret ? was : state));
  };

  /**
   * Lay a pick into the value as it is now, unless its span changed or the
   * edit ended meanwhile. The value is written when its edit is kept, so
   * what the pick writes (a new node) is a step of its own, made first:
   * refused, the text stays as typed.
   */
  const lay = async (made: TriggerPick | null | Promise<TriggerPick | null>, span: OpenTrigger) => {
    const el = editRef.current;
    if (el === null || refs === null || serializeEditable(el) !== typed.text) return;
    const typedNow = () => serializeEditable(el).slice(span.start, span.end);
    const was = typedNow();
    const moved = () => editRef.current !== el || typedNow() !== was;
    const pick = await made;
    if (pick === null || moved()) return;
    if ("consume" in pick) {
      await pick.consume();
      return;
    }
    if (pick.write !== undefined) {
      const { write } = pick;
      const landed = await browserHost().writes.together(async (writes) => {
        await write(writes);
        return true;
      });
      if (landed === null || moved()) return;
    }
    const text = serializeEditable(el);
    const next = text.slice(0, span.start) + pick.insert + text.slice(span.end);
    const caret =
      Math.max(span.end, getCaretSerializedOffset(el)) + pick.insert.length - was.length;
    renderInlineMarkdown(el, next, refs);
    setCaretSerializedOffset(el, caret);
    take({ text: next, caret }, "pick");
    pick.landed?.();
  };
  return { typed, history, take, lay };
}

/**
 * A caret value while it edits: the inline tree made contentEditable, typing
 * read back through `readInlineInput` (outside an IME composition). A text
 * value is a text, so `[[` opens the node picker at its caret as it does in
 * node text (`useTextTriggers`), and a pick lays its reference into the value
 * being edited; the edit is written when it is kept, as all of it is.
 */
function CaretEditor({
  editRef,
  draft,
  placeholder,
  className,
  refs,
  nodes,
  holder,
  onFinish,
  onPaste,
}: {
  editRef: React.RefObject<HTMLDivElement | null>;
  /** What the edit begins with. */
  draft: string;
  placeholder: string | undefined;
  className: string;
  /** How the text's references read (`RefLook`); null for a plain editor, which has no tree to re-form. */
  refs: RefLook | null;
  /** What `[[` offers, less the node holding the value. */
  nodes: NodeMap;
  holder: string | null;
  onFinish: () => void;
  onPaste: (e: React.ClipboardEvent<HTMLDivElement>) => void;
}) {
  const composing = useRef(false);
  const { typed, history, take, lay } = useDraft(editRef, draft, refs);
  const triggers = useTextTriggers({
    editing: refs !== null,
    text: typed.text,
    cursor: typed.caret,
    nodes,
    nodeId: holder ?? "",
    textNodeId: holder ?? "",
    anchorRef: useValueAnchor(editRef),
    apply: lay,
  });

  const read = () => {
    if (editRef.current === null || refs === null) return;
    take(readInlineInput(editRef.current, refs, composing.current));
    triggers.resume();
  };
  useRevealMarkup(editRef, true, (caret) => {
    if (editRef.current !== null) take({ text: serializeEditable(editRef.current), caret });
  });
  useShareText({
    editorRef: editRef,
    text: typed.text,
    triggers,
    // A plain editor has no tree to lay a step into: the browser's own does there.
    ...(refs === null ? {} : { history }),
    composing,
    read,
  });

  return (
    <>
      <div
        key="edit"
        ref={editRef}
        className={className}
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        data-editable-text="true"
        data-placeholder={placeholder}
        onInput={(e) => {
          composing.current = composingAfter(e.nativeEvent, composing.current);
          read();
        }}
        onKeyDown={(e) => {
          if (isCompositionKey(e.nativeEvent, composing.current)) return;
          // A step's keys, and an open picker's, are its own: the slot must not also commit or leave.
          if (history.keyDown(e) || triggers.keyDown(e)) e.stopPropagation();
        }}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={() => {
          composing.current = false;
          read();
        }}
        onBlur={onFinish}
        onPaste={onPaste}
      />
      {triggers.list}
    </>
  );
}

/**
 * A caret value at rest: its inline tree (text), its link (url) or its plain
 * string, or — refused input — that input marked with the reason.
 */
function CaretRest({
  viewRef,
  className,
  text,
  href,
  markdown,
  chip,
  refs,
  rejected,
}: {
  viewRef: React.RefObject<HTMLDivElement | null>;
  className: string;
  /** Null: the slot is unset and shows its placeholder. */
  text: string | null;
  href: FollowTarget | null;
  markdown: boolean;
  /** A secret's reference: shown as a code chip, as inline code is. */
  chip: boolean;
  refs: RefLook;
  rejected: RejectedInput | null;
}) {
  const long = useLongValue(viewRef, text);
  return (
    <>
      <div className="flex min-w-0 flex-1 flex-col">
        <div
          key="view"
          ref={viewRef}
          className={cn(className, long.clamped && LONG_VALUE_CLAMP)}
          data-editable-text="true"
          data-empty-placeholder={text === null ? "true" : undefined}
          data-rejected={rejected !== null ? "true" : undefined}
          data-clamped={long.clamped ? "true" : undefined}
          aria-invalid={rejected !== null || undefined}
          title={rejected?.reason}
        >
          {/* D17: empty state is CSS-only (:empty::before) — the DOM stays
            empty so the caret lands on a truly blank editor. */}
          {text === null ? null : href?.kind === "href" ? (
            <UrlLink href={href.href} />
          ) : markdown ? (
            <InlineMarkdown text={text} refs={refs} />
          ) : chip ? (
            <span className={INLINE_TEXT_CLASSES.code} data-secret-ref="true">
              {text}
            </span>
          ) : (
            text
          )}
        </div>
        {long.toggle && (
          <button
            type="button"
            tabIndex={-1}
            aria-expanded={!long.clamped}
            data-long-value-toggle="true"
            className="self-start px-1 text-meta text-faint-foreground hover:text-muted-foreground"
            onClick={(e) => {
              // Reading it whole is not editing it.
              e.stopPropagation();
              long.flip();
            }}
          >
            {long.clamped ? "Show more" : "Show less"}
          </button>
        )}
      </div>
      {rejected !== null && (
        <span
          className="flex h-6 w-4 shrink-0 items-center justify-center text-warning"
          title={rejected.reason}
          data-mismatch-warning="true"
        >
          <WarningIcon size={11} weight="fill" aria-hidden />
        </span>
      )}
    </>
  );
}

/** How many lines a long value shows at rest before it is clamped (DESIGN-UI.md → Long text). */
const LONG_VALUE_CLAMP = "line-clamp-6";

/**
 * Whether a value at rest is clamped (DESIGN-UI.md → Long text): a value
 * longer than its clamp shows the clamp's lines and a toggle to read it
 * whole, and back. Whether it overflows is measured on the drawn value, again
 * when its text or its width changes; reading it whole is this drawn
 * value's passing state, written nowhere.
 */
function useLongValue(viewRef: React.RefObject<HTMLDivElement | null>, text: string | null) {
  const [whole, setWhole] = useState(false);
  const [overflows, setOverflows] = useState(false);
  useLayoutEffect(() => {
    const el = viewRef.current;
    // An unset value has nothing to clamp; a new text is measured anew.
    if (el === null || whole || text === null) return undefined;
    const measure = () => setOverflows(el.scrollHeight > el.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [viewRef, text, whole]);
  return {
    clamped: !whole,
    toggle: whole || overflows,
    flip: () => setWhole((was) => !was),
  };
}

/**
 * A url value at rest: a real anchor, so the browser's own open, middle-click,
 * status-bar preview and "Copy link" all work. The label is short and capped
 * below the slot's width, so there is always space beside it to click into
 * the value; the full url is the title.
 */
function UrlLink({ href }: { href: string }) {
  const tab = useRowTab();
  return (
    <a
      className={cn(
        INLINE_TEXT_CLASSES.link,
        "inline-block max-w-[calc(100%-0.75rem)] truncate align-bottom text-primary",
        "underline decoration-primary/25 underline-offset-2 hover:decoration-primary/60",
      )}
      href={href}
      tabIndex={tab}
      title={href}
      target="_blank"
      rel="noopener noreferrer"
    >
      {urlLabel(href)}
    </a>
  );
}

/** Text: inline markdown at rest, the live preview while edited. */
export function TextSurface(props: ValueSurfaceProps) {
  return <CaretValue {...props} display="markdown" />;
}

/** A url: a link at rest, labelled short. */
export function UrlSurface(props: ValueSurfaceProps) {
  return <CaretValue {...props} display="link" />;
}

/** A secret: the reference to where its key lives, as a chip; never a key. */
export function SecretSurface(props: ValueSurfaceProps) {
  return <CaretValue {...props} display="reference" />;
}

/** A number: grouped in the locale's separators at rest. */
export function NumberSurface(props: ValueSurfaceProps) {
  return <CaretValue {...props} display="number" />;
}

/**
 * A checkbox value: a real checkbox, not a switch (a switch reads as a device
 * setting). The slot owns the toggle; this is a button so it is a Tab stop
 * and Space or Enter activate it: the line's square around the mark drawn,
 * and a finger wide to a finger. Unset and off look the same.
 */
export function CheckboxSurface({ value, field }: ValueSurfaceProps) {
  const on = value.t === "bool" && value.v;
  const tab = useRowTab();
  return (
    <span className="flex kb-finger-targets">
      <button
        type="button"
        role="checkbox"
        tabIndex={tab}
        aria-checked={on}
        aria-readonly={field.readOnly || undefined}
        aria-label={on ? "Checked" : "Unchecked"}
        className={cn(
          "group/check flex size-6 shrink-0 items-center rounded-xs px-1",
          !field.readOnly && "cursor-pointer",
        )}
        data-icon-button="md"
      >
        <CheckMark checked={on} />
      </button>
    </span>
  );
}

/** One editor and slot lifecycle for the kinds that use the calendar. */
export function DateSurface({
  format = dayFormat,
  value,
  spec,
  editing,
  seed,
  rejected,
  onEnd,
  handleRef,
}: ValueSurfaceProps & { format?: CalendarFormat }) {
  const { edit, label, title } = format.display(spec.text(value));

  if (editing) {
    return (
      <DateEditor
        format={format}
        initialText={seed ?? rejected?.text ?? edit}
        onCommit={(text) => onEnd(spec.parse(text), text)}
        onCancel={() => onEnd()}
        handleRef={handleRef}
      />
    );
  }

  const shown = rejected?.text ?? label;
  return (
    <span className="flex min-w-0 items-start">
      <span
        className={cn(
          editableClass,
          "cursor-text tabular-nums",
          shown === ""
            ? "empty-placeholder"
            : rejected !== null
              ? "text-warning underline decoration-wavy decoration-warning/50 underline-offset-2"
              : "text-muted-foreground",
        )}
        data-empty-placeholder={shown === "" ? "true" : undefined}
        data-rejected={rejected !== null ? "true" : undefined}
        title={rejected?.reason ?? title}
      >
        {shown}
      </span>
      {rejected !== null && (
        <span
          className="flex h-6 w-4 shrink-0 items-center justify-center text-warning"
          title={rejected.reason}
          data-mismatch-warning="true"
        >
          <WarningIcon size={11} weight="fill" aria-hidden />
        </span>
      )}
    </span>
  );
}

export function InstantSurface(props: ValueSurfaceProps) {
  return <DateSurface {...props} format={instantFormat} />;
}

export function ColorSurface({ value, spec, field, onEnd }: ValueSurfaceProps) {
  return (
    <ColorSwatchEditor
      value={spec.text(value)}
      readOnly={field.readOnly}
      onCommit={(hex) => onEnd(spec.parse(hex), hex)}
    />
  );
}

/**
 * Color field editor — palette swatches + optional custom hex.
 * Used for sys.f.color on tag schema (and any other color field). A swatch
 * is a line tall and wide to press and its colour is drawn inside it, so the
 * first colour stands on the value column, as a value's first letter does.
 */
export function ColorSwatchEditor({
  value,
  readOnly = false,
  onCommit,
}: {
  value: string;
  /** The field may not be written here: the colours show which is chosen, and none can be pressed. */
  readOnly?: boolean;
  onCommit: (hex: string) => void;
}) {
  const current = value.trim();
  const [custom, setCustom] = useState(current);
  const tab = useRowTab();

  return (
    <div
      className="flex min-h-6 flex-wrap items-center"
      data-color-swatch-editor="true"
      role="group"
      aria-label="Color"
    >
      {TAG_PALETTE.map((hex) => {
        const selected = current.toLowerCase() === hex.toLowerCase();
        return (
          <button
            key={hex}
            type="button"
            disabled={readOnly}
            tabIndex={tab}
            title={hex}
            aria-label={`Set color ${hex}`}
            aria-pressed={selected}
            className={cn(
              "group/swatch flex size-6 shrink-0 items-center justify-center rounded-sm",
            )}
            onClick={() => {
              setCustom(hex);
              onCommit(hex);
            }}
          >
            <span
              aria-hidden
              className={cn(
                "size-4 rounded-sm border transition-shadow",
                selected
                  ? "border-foreground/50 ring-2 ring-primary/40"
                  : "border-foreground/15 group-hover/swatch:border-foreground/35",
              )}
              style={{ backgroundColor: hex }}
            />
          </button>
        );
      })}
      <input
        type="text"
        disabled={readOnly}
        value={custom}
        tabIndex={tab}
        spellCheck={false}
        placeholder="#hex"
        aria-label="Custom color hex"
        className={cn(
          "ml-1 h-5 w-[5.5rem] rounded-sm border border-border bg-transparent px-1",
          "font-mono text-label text-muted-foreground",
          "placeholder:text-faint-foreground",
        )}
        onChange={(e) => setCustom(e.target.value)}
        onBlur={() => {
          const next = custom.trim();
          if (/^#[0-9a-fA-F]{3,8}$/.test(next) && next !== current) {
            onCommit(next);
          } else {
            setCustom(current);
          }
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") {
            e.preventDefault();
            asInstance(e.target, HTMLElement)?.blur();
          }
        }}
      />
    </div>
  );
}

/** A resolved ref: the target's own row. Activating the slot opens the search. */
function ResolvedRefRow({
  refId,
  target,
  name,
  state,
  onFollow,
}: {
  refId: string;
  target: OutlineNode;
  /** The target's name (`nameIn`, DESIGN.md → Display text). */
  name: string;
  state: RefState;
  onFollow: Follow;
}) {
  // A row on the value column, its bullet hung in the label's last glyph
  // column, so its words start where every value's do.
  return (
    <div style={HANGING_GLYPH}>
      <NodeRow
        depth={0}
        nodeId={refId}
        className="cursor-pointer"
        bullet={
          <Bullet
            node={{ ...target, collapsed: true }}
            isRef
            onClick={(e) => {
              e.stopPropagation();
              // A value's bullet has nothing of its own to expand, so it follows.
              const intent = bulletClickIntent(e, false);
              if (intent !== "toggle") onFollow(nodeTarget(refId), intent);
            }}
          />
        }
        content={
          // The name has the line, and is cut short only where it is longer
          // than one; tags that do not fit after it take the next.
          <div className="flex min-w-0 flex-1 flex-wrap items-start gap-x-1.5" data-ref-value="">
            {/* The label is a pointer segment: a plain click follows it, the
              way a `[[ref]]` pill does. The rest of the row edits the value. */}
            <span
              className={cn(
                KB_TEXT_CLASS,
                "max-w-full cursor-pointer truncate text-muted-foreground hover:underline",
                "decoration-foreground/25 underline-offset-2",
              )}
              {...{ [KB_REF_ID_ATTR]: refId }}
            >
              <RefName name={name || "​"} state={state} />
            </span>
            {target.tags.length > 0 && <TagChipGroup tags={target.tags} onFollow={onFollow} />}
          </div>
        }
      />
    </div>
  );
}

/**
 * A value whose node is gone, named as every reference to one is
 * (`RefName`): words in the value column, a press on which edits the slot.
 */
function GoneValue({
  id,
  display,
  context,
}: Pick<ValueSurfaceProps, "display" | "context"> & { id: string }) {
  const { schema } = context;
  return (
    <span className={cn(editableClass, "block cursor-text truncate")}>
      <RefName name={textOr(display, refNameIn(schema, id))} state={refStateIn(schema, id)} />
    </span>
  );
}

/**
 * A ref value: one of four states. While the slot edits, the search; at rest,
 * the target's row, the name of one that is gone, or the quiet placeholder of
 * an unset slot.
 *
 * The field's declared targets are an *input* to candidate resolution, never
 * a filter over its output — lib/refs owns membership (`refSearchOf`), and a
 * field's declared targets outrank its hide-infrastructure heuristic.
 */
export function RefSurface({
  value,
  spec,
  editing,
  seed,
  display,
  fieldId,
  context,
  field,
  onEnd,
  onFollow,
}: ValueSurfaceProps) {
  const refId = spec.text(value);
  if (editing) {
    return (
      <FieldPicker
        fieldId={fieldId}
        context={context}
        field={field}
        initialQuery={seed}
        onReplace={(id) => onEnd(spec.parse(id), id)}
        onClose={() => onEnd()}
      />
    );
  }
  const target = context.schema.get(refId);
  if (target) {
    const name = nameIn(context.schema, refId);
    const state = refStateIn(context.schema, refId);
    return (
      <ResolvedRefRow refId={refId} target={target} name={name} state={state} onFollow={onFollow} />
    );
  }
  if (refId) return <GoneValue id={refId} display={display} context={context} />;
  return (
    <span
      className={cn(editableClass, "block cursor-text empty-placeholder")}
      data-empty-placeholder="true"
      data-ref-slot="closed"
    />
  );
}

/**
 * An option value: a node picked from its field's own list, drawn as the chip
 * a tag is drawn as, in the option's colour (`optionColorOf`). The chip is a
 * pointer segment — a plain click opens the option's page — and the slot
 * around it edits, opening the same picker a ref value uses.
 */
export function OptionSurface({
  value,
  spec,
  editing,
  seed,
  display,
  fieldId,
  context,
  field,
  onEnd,
}: ValueSurfaceProps) {
  const optionId = spec.text(value);
  const preview = useOptionPreview(fieldId);
  if (editing) {
    return (
      <FieldPicker
        fieldId={fieldId}
        context={context}
        field={field}
        initialQuery={seed}
        onReplace={(id) => onEnd(spec.parse(id), id)}
        onClose={() => onEnd()}
      />
    );
  }
  const option = context.schema.get(optionId);
  if (option) {
    return (
      <span className="flex h-6 items-center gap-1 px-1">
        {preview?.(optionId)}
        <OptionChip
          id={optionId}
          label={refNameIn(context.schema, optionId)}
          color={optionColorOf(option, context.schema.get(fieldId))}
          state={refStateIn(context.schema, optionId)}
        />
      </span>
    );
  }
  if (optionId) return <GoneValue id={optionId} display={display} context={context} />;
  return (
    <span
      className={cn(editableClass, "block cursor-text empty-placeholder")}
      data-empty-placeholder="true"
      data-ref-slot="closed"
    />
  );
}
