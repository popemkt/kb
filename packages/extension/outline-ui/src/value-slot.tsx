import { useContext, useLayoutEffect, useRef, useState } from "react";
import {
  asElement,
  cn,
  emptyValueForType,
  isCompositionKey,
  Reveal,
  routePointerClick,
  type EditHandle,
  type FieldContext,
  type FieldHandle,
  type Follow,
  type PropValue,
  type RejectedInput,
  type ValueKindSpec,
  pointMark,
  readCaretGeometry,
  ValueKindPoint,
  useHeldDraft,
  useRowTab,
} from "@kb/ui-sdk";
import type { FieldType, ParsedValue } from "@kb/model";
import { FieldForm } from "./field-drawing";
import { SlotComposing, useSlotComposing } from "./slot-composing";
import { useSlotKind } from "./slot-kind";
import { EDITOR_MODES, toggledValue } from "./value-kind";
import { valueSlotIntent, type ValueSlotIntent } from "./value-slot-keymap";
import { useOutlineHost } from "./outline-host";
import { caretBeside } from "./caret-walk";
import {
  arriveAt,
  type CaretLine,
  neighbourSlot,
  registerSlot,
  rowOfSlot,
  slotIndex,
} from "./value-slot-nav";

type CaretGeometry = ReturnType<typeof readCaretGeometry>;

export interface ValueSlotProps {
  /** The stored value, or null for a slot that holds none yet. */
  value: PropValue | null;
  fieldType: FieldType;
  /** The field this value belongs to; a field may name its own kind. */
  fieldId: string;
  /** What the value resolves against (`fieldContextOf`). */
  context: FieldContext;
  /** Pre-formatted label for a ref value, when the caller already has one. */
  display?: string;
  /**
   * This slot exists because the user asked for it (Enter at the end of a value, the inline "+"), so the
   * gesture that created it owns the focus and the editor opens straight
   * away. A slot that exists only because the field is unset passes false and
   * renders as a quiet placeholder until it is aimed at.
   */
  autoOpen?: boolean;
  onCommit: (next: PropValue) => void;
  /** Carry out a follow from inside the value (`useFollow`). */
  onFollow: Follow;
  /**
   * The field as a whole, from the stack that holds its values. A slot on its
   * own (a story, a test) is a lone single-valued field.
   */
  field?: FieldHandle;
  /**
   * Take this value out of the field: a stored one is removed, a new one not
   * yet written is dropped. A typed value left empty is taken out this way.
   */
  onRemove?: () => void;
  /** What an empty slot says while it waits for a value; the default is "Empty". */
  placeholder?: string;
}

/**
 * How an edit ended: nothing changed, a value written, or the value taken
 * out (nothing typed into a new one, or a typed one emptied).
 */
type EditOutcome = "kept" | "changed" | "removed";

/** Where the keyboard goes once an edit a key ended has landed, by how it ended. */
type AfterEdit = (outcome: EditOutcome) => void;

/** Where the keyboard goes from value `element` of `field`, by what became of it. */
function landingsOf(element: HTMLElement | null, field: FieldHandle) {
  /** On from this value: the neighbour at rest, or out of the field to the row. */
  const moveOn = (delta: -1 | 1) => {
    const neighbour = element === null ? null : neighbourSlot(element, delta);
    if (neighbour !== null) arriveAt(neighbour, "rest");
    else field.leave(delta === -1 ? "up" : "down");
  };

  /** Once the value is taken out: a neighbour at rest, else the row. */
  const afterRemoval = () => {
    const neighbour =
      element === null ? null : (neighbourSlot(element, -1) ?? neighbourSlot(element, 1));
    if (neighbour !== null) arriveAt(neighbour, "rest");
    else field.leave("back");
  };

  /** This value again, at rest, once an edit has landed; if it was taken out, where that goes. */
  const stay = (): AfterEdit => {
    const index = element === null ? -1 : slotIndex(element);
    return (outcome) => {
      if (outcome === "removed") afterRemoval();
      else if (outcome === "changed" && index >= 0) field.focusSlot(index);
      else element?.focus();
    };
  };

  return { moveOn, afterRemoval, stay };
}

/** A slot with no stack around it has nothing to remove itself from. */
const noRemove = (): void => undefined;

/** A slot with no stack around it: one value, replaced by what is picked. */
function loneField(value: PropValue | null, onCommit: (next: PropValue) => void): FieldHandle {
  return {
    holder: null,
    values: value === null ? [] : [value],
    many: false,
    readOnly: false,
    add: onCommit,
    remove: () => undefined,
    create: () => Promise.resolve(null),
    openPicker: () => undefined,
    addSlot: () => undefined,
    addValue: () => undefined,
    leave: () => undefined,
    claimKeyboard: () => undefined,
    focusSlot: () => undefined,
  };
}

/**
 * One value of one field — the unit every gesture on a value is written for.
 *
 * The slot owns the gestures and the kind owns only data: whether a click
 * edits or toggles, whether the slot is a Tab stop, which keys commit and
 * revert. A kind's surface (`useSlotKind`) draws the value and, while
 * `editing`, its editor; it has no click handler of its own. So a gesture
 * reads the same on every type, and a new type is rows in two tables rather
 * than another component deciding its own clicks.
 *
 * **Focus belongs to the gesture that created the slot, not to the slot being
 * empty.** An unset slot renders closed, is a Tab stop as a set one is, and
 * opens by Enter, F2, a click or the first character typed, never because the
 * focus arrived; `autoOpen` opens the ones the user minted. Openness is one
 * state, here.
 *
 * Of a read-only field (`FieldHandle.readOnly`) it is the same slot, at rest
 * for good: it is read, focused, followed and left as any other.
 */
export function ValueSlot({
  value,
  fieldType,
  fieldId,
  context,
  display = "",
  autoOpen = false,
  onCommit,
  onFollow,
  field = loneField(value, onCommit),
  onRemove = noRemove,
  placeholder,
}: ValueSlotProps) {
  const { name, spec, Surface } = useSlotKind(fieldType, fieldId, context.schema);
  const shown = value ?? emptyValueForType(fieldType);
  const slot = useSlotGestures({
    spec,
    shown,
    isNew: value === null,
    autoOpen,
    field,
    onCommit,
    onRemove,
    onFollow,
  });

  return (
    <div
      // A value the keyboard is on reads as selected, the way a row does. One
      // being pressed is about to open, so it does not light up for the press.
      className={cn(
        "min-w-0 rounded-sm focus:not-active:kb-selected-ground",
        // Words that open no editor are not under a caret.
        field.readOnly && "[&_.cursor-text]:cursor-default",
      )}
      data-value-slot={name}
      {...pointMark(ValueKindPoint)}
      data-editing={slot.editing ? "true" : undefined}
      {...slot.props}
    >
      <SlotComposing value={slot.composing}>
        <Surface
          value={shown}
          blank={slot.blank}
          editing={slot.editing}
          caretAt={slot.caretAt}
          seed={slot.seed}
          rejected={slot.rejected}
          spec={spec}
          display={display}
          fieldId={fieldId}
          context={context}
          onEnd={slot.end}
          handleRef={slot.handle}
          field={field}
          placeholder={placeholder}
          onFollow={onFollow}
        />
      </SlotComposing>
    </div>
  );
}

interface SlotArgs {
  spec: ValueKindSpec;
  shown: PropValue;
  /** The slot holds no stored value yet. */
  isNew: boolean;
  autoOpen: boolean;
  field: FieldHandle;
  onCommit: (next: PropValue) => void;
  onRemove: () => void;
  onFollow: Follow;
}

/**
 * A slot's editing state: open or closed (and where a caret editor opens),
 * refused input, and the two transitions — `begin` and `end` — every gesture
 * goes through.
 */
function useSlotEditing(
  { spec, shown, isNew, autoOpen, field, onCommit, onRemove }: SlotArgs,
  element: React.RefObject<HTMLDivElement | null>,
) {
  const mode = EDITOR_MODES[spec.editor];
  /** Open (where a caret editor's caret goes, and a key typed to open it); closed is null. */
  const [entry, setEntry] = useState<{ at: number | "end"; seed?: string } | null>(
    autoOpen && mode.autoOpens ? { at: "end" } : null,
  );
  /** Typed text the kind refused: shown, marked, and where the next edit starts. */
  const [rejected, setRejected] = useState<RejectedInput | null>(null);
  const handle = useRef<EditHandle>(null);
  /**
   * Where the keyboard goes once the edit lands, set by the key that ended
   * it (Enter, Escape, Tab, an arrow): the next value's new slot, a
   * neighbour, this value again. It hears how the edit ended, so a value
   * taken out still sends the keyboard where its key meant.
   */
  const then = useRef<AfterEdit | null>(null);
  /** The edit is ending: the focus that its end moves leaves the editor, and that is no second end. */
  const ending = useRef(false);
  /** The edit ended, so what its editor still shows is no draft. */
  const over = useRef(false);

  useHeldDraft(field.holder, "Value", () =>
    over.current ? null : (handle.current?.draft() ?? null),
  );

  /**
   * Activate the slot: open its editor — with the caret at `at`, for a caret
   * editor, and `seed` as the text when a key opened it — or, for a toggle,
   * flip it, the keyboard staying on the value. Every way in to an edit
   * comes through here, so a read-only field's value takes the keyboard and
   * stays at rest.
   */
  const begin = (at: number | "end" = "end", seed?: string) => {
    if (field.readOnly) element.current?.focus();
    else if (spec.editor === "toggle") {
      const land = landingsOf(element.current, field).stay();
      onCommit(toggledValue(shown));
      land("changed");
    }
    // A many-valued field is picked as a whole: its stack draws one picker
    // over every value, so toggling this value off cannot close it.
    else if (spec.editor === "picker" && field.many) field.openPicker(seed);
    else if (spec.editor !== "swatch") {
      over.current = false;
      setEntry(seed === undefined ? { at } : { at, seed });
    }
  };

  /** What an edit's end does to the value, and the keyboard's landing once it is done. */
  const land = (parsed: ParsedValue | undefined, text: string, next: AfterEdit | null) => {
    if (parsed === undefined) {
      setRejected(null);
      // Nothing typed into a new value's slot: there is no value to keep.
      if (spec.editor === "caret" && isNew) {
        onRemove();
        next?.("removed");
      } else next?.("kept");
    } else if (spec.editor === "caret" && text.trim() === "") {
      // A typed value emptied is a value taken out, not a blank one kept.
      setRejected(null);
      onRemove();
      next?.("removed");
    } else if (parsed.ok) {
      setRejected(null);
      onCommit(parsed.value);
      next?.("changed");
    } else {
      setRejected({ text, reason: parsed.reason });
      // Refused, it is still this value to put right, whichever key ended it.
      if (next !== null) element.current?.focus();
    }
  };

  /**
   * The edit is over. One its editor ended with the keyboard still in it (a
   * pick, its Escape, a day pressed) leaves the keyboard on the value; one
   * that ended because the focus went elsewhere leaves it where it went.
   */
  const end = (parsed?: ParsedValue, text = "") => {
    if (ending.current) return;
    ending.current = true;
    over.current = true;
    const slot = element.current;
    const held = slot?.contains(slot.ownerDocument.activeElement) === true;
    const next = then.current ?? (held ? landingsOf(slot, field).stay() : null);
    then.current = null;
    setEntry(null);
    land(parsed, text, next);
    ending.current = false;
  };

  /** Commit what is typed, and carry on to `after` once the commit lands. */
  const commitThen = (after: AfterEdit) => {
    then.current = after;
    handle.current?.commit();
  };

  /** Put the value back, and carry on to `after` once the editor has closed. */
  const cancelThen = (after: AfterEdit) => {
    then.current = after;
    handle.current?.cancel();
  };

  return { mode, entry, rejected, setRejected, handle, begin, end, commitThen, cancelThen };
}

/** What each keymap intent does to a slot, and where the keyboard goes after. */
function useSlotIntents({
  element,
  handle,
  field,
  onRemove,
  begin,
  commitThen,
  cancelThen,
  setRejected,
  hidesValue,
  follow,
  lines,
}: {
  element: React.RefObject<HTMLDivElement | null>;
  handle: React.RefObject<EditHandle | null>;
  field: FieldHandle;
  onRemove: () => void;
  begin: (at?: number | "end", seed?: string) => void;
  commitThen: (after: AfterEdit) => void;
  cancelThen: (after: AfterEdit) => void;
  setRejected: (next: RejectedInput | null) => void;
  /** It shows refused words over the value it holds: taking those out brings the value back. */
  hidesValue: boolean;
  follow: () => void;
  lines: () => CaretGeometry;
}): Readonly<Record<ValueSlotIntent, (e: React.KeyboardEvent) => void>> {
  /** Read as the key is pressed: the value may be redrawn by what the key does. */
  const landings = () => landingsOf(element.current, field);

  const host = useOutlineHost();
  /** The text above or below this value, for a caret; a value on its own has only its neighbours. */
  const beside = (step: -1 | 1) => {
    const slot = element.current;
    const row = slot === null ? null : rowOfSlot(slot);
    if (slot === null || row === null) return () => landings().moveOn(step);
    return caretBeside(row, host, slot, step);
  };
  /** With no text there, the key is the browser's; refused, the words stay under the caret to put right. */
  const caretOn = (e: React.KeyboardEvent, step: -1 | 1) => {
    const arrive = beside(step);
    if (arrive === null) return;
    e.preventDefault();
    const refusal = handle.current?.refusal?.() ?? null;
    const { x } = lines();
    if (refusal === null) commitThen(() => arrive(x));
    else setRejected(refusal);
  };

  /** `contain` only keeps the key in. */
  return {
    edit: () => begin("end"),
    toggle: () => begin(),
    type: (e) => begin("end", e.key),
    remove: () => {
      if (hidesValue) return setRejected(null);
      const { afterRemoval } = landings();
      onRemove();
      afterRemoval();
    },
    leave: () => field.leave("back"),
    previous: () => landings().moveOn(-1),
    next: () => landings().moveOn(1),
    commit: () => commitThen(landings().stay()),
    commitAndAdd: () => commitThen(() => field.addSlot()),
    commitAndPrevious: () => {
      const { moveOn } = landings();
      commitThen(() => moveOn(-1));
    },
    commitAndNext: () => {
      const { moveOn } = landings();
      commitThen(() => moveOn(1));
    },
    caretUp: (e) => caretOn(e, -1),
    caretDown: (e) => caretOn(e, 1),
    cancel: () => {
      setRejected(null);
      cancelThen(landings().stay());
    },
    removeEmpty: () => {
      const el = element.current;
      const before = el === null ? null : neighbourSlot(el, -1);
      const above = beside(-1);
      onRemove();
      if (before !== null) arriveAt(before, "edit");
      else if (above !== null) above(null);
      else field.leave("up");
    },
    softBreak: () => handle.current?.softBreak(),
    follow,
    contain: () => undefined,
  };
}

/** What a key means that the browser may act on too: its step says, or lets it. */
const MAY_BE_NATIVE: ReadonlySet<ValueSlotIntent> = new Set([
  "contain",
  "cancel",
  "caretUp",
  "caretDown",
]);

/** Whether a press on a toggle's slot is on its box, which flips it: one beside it only lands on the value. */
const pressesBox = (target: EventTarget): boolean =>
  (asElement(target)?.closest("button") ?? null) !== null;

/** Where a caret lands in the value of `slot`: on its first or last line, nearest column `x`. */
function landingAt(
  slot: Element,
  handle: EditHandle | null,
  x: number | null,
  line: CaretLine,
): number | "end" {
  if (x === null) return line === "first" ? 0 : "end";
  const { top, bottom, left, right, height } = slot.getBoundingClientRect();
  const inset = Math.min(height / 2, 12);
  const across = Math.max(left + 1, Math.min(x, right - 1));
  return handle?.caretAtPoint(across, line === "first" ? top + inset : bottom - inset) ?? "end";
}

/** The visual lines around the caret in `slot`. An editor that is no text of the page is one line. */
function linesAround(slot: Element | null, hasCaret: boolean): CaretGeometry {
  const text = slot?.querySelector<HTMLElement>("[contenteditable='true']") ?? null;
  return text === null
    ? { onFirstLine: hasCaret, onLastLine: hasCaret, x: null }
    : readCaretGeometry(text);
}

/**
 * A slot's gestures: the focus, click, composition and key handlers its
 * element takes, over its editing state. Every gesture on a value is here.
 */
function useSlotGestures(args: SlotArgs) {
  const { spec, shown, field, onRemove, onFollow } = args;
  const element = useRef<HTMLDivElement>(null);
  const { mode, entry, rejected, handle, begin, end, ...ends } = useSlotEditing(args, element);
  const editing = entry !== null;
  const blank = spec.isBlank(shown);
  const { composing, heard } = useSlotComposing(editing);
  const target = spec.follow(shown);

  useLayoutEffect(() => {
    const el = element.current;
    if (el === null) return undefined;
    return registerSlot(el, {
      focus: () => el.focus({ preventScroll: false }),
      editAtEnd: () => (spec.editor === "toggle" ? el.focus() : begin("end")),
      // A field that holds many, from a value it holds, adds the next; any
      // other slot is where its value is set.
      add: () => (field.many && !args.isNew && !field.readOnly ? field.addValue() : begin("end")),
      caret:
        spec.editor !== "caret" || field.readOnly
          ? undefined
          : (x, line) => begin(landingAt(el, handle.current, blank ? null : x, line)),
    });
  });

  const follow = () => {
    if (target !== null) onFollow(target, "open");
  };

  const caret = () => handle.current?.caret() ?? null;
  const lines = () => linesAround(element.current, caret() !== null);
  const apply = useSlotIntents({
    element,
    handle,
    field,
    onRemove,
    begin,
    ...ends,
    hidesValue: rejected !== null && !args.isNew,
    follow,
    lines,
  });

  const tab = useRowTab();
  const form = useContext(FieldForm);
  const isStop = mode.tabStop === "slot" && !editing;
  const asks = isStop && blank && !field.readOnly;

  const props = {
    ref: element,
    // The outline's arrows arrive on every value; Tab on what its kind says.
    tabIndex: isStop ? tab : -1,
    role: asks ? "button" : undefined,
    // GAP [[01MANQ289ZY78AVCPS9RWKSQRZ]]: it does not say which field.
    "aria-label": asks ? "Set value" : undefined,
    onMouseDown: asks && form === "row" ? Reveal.keepTouchFocus : undefined,
    onFocus: () => field.claimKeyboard(),
    onClick: (e: React.MouseEvent) => {
      if (editing) return;
      // A pointer segment (a ref label, a link) follows on a plain click, as
      // it does in node text; a modifier click follows from anywhere.
      if (routePointerClick(e, onFollow)) return;
      if (target !== null && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        follow();
        return;
      }
      if (spec.editor === "toggle") {
        e.stopPropagation();
        if (!pressesBox(e.target)) return element.current?.focus();
      }
      // The caret lands where the click did, as it does in node text.
      begin(handle.current?.caretAtPoint(e.clientX, e.clientY) ?? "end");
    },
    ...heard,
    onKeyDown: (e: React.KeyboardEvent) => {
      // A key inside an open picker, or a date editor's move, is theirs; it only
      // reaches here if they let it.
      const intent = valueSlotIntent(e, {
        editing,
        readOnly: field.readOnly,
        keys: mode.keys,
        composing: isCompositionKey(e.nativeEvent, composing.current),
        canFollow: target !== null,
        toggles: spec.editor === "toggle",
        addsOnEnter: () => field.many && handle.current?.atEnd() === true,
        hasValue: (delta) =>
          element.current !== null && neighbourSlot(element.current, delta) !== null,
        onFirstLine: () => lines().onFirstLine,
        onLastLine: () => lines().onLastLine,
        textEmpty: () => caret()?.length === 0,
      });
      if (intent === null) return;
      // A key the slot takes is its own: the outline behind it must not also
      // act on it.
      e.stopPropagation();
      if (!MAY_BE_NATIVE.has(intent)) e.preventDefault();
      apply[intent](e);
    },
  };

  return {
    blank,
    editing,
    caretAt: entry?.at ?? "end",
    seed: entry?.seed,
    rejected,
    handle,
    end,
    composing,
    props,
  };
}
