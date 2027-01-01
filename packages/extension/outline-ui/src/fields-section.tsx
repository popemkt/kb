import {
  type ContextType,
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { cardinalityOf, declaresOptionSet, type FieldType } from "@kb/model";
import { PlusIcon, XIcon } from "@phosphor-icons/react";
import {
  lazy,
  LazyPart,
  fieldsSectionOfSelector,
  fieldsSectionProps,
  fieldInkOn,
  browserHost,
  cn,
  type FieldContext,
  FieldRow,
  type Follow,
  formatPropValue,
  IconButton,
  isReadOffGraph,
  isValueMismatch,
  refCreationOf,
  refStateIn,
  refSearchOf,
  type PropValue,
  Reveal,
  resolveFieldTypeById,
  type resolveVisibleProps,
  useFollow,
  useFieldEditor,
  useFieldWrite,
  useGraphRead,
  useOptionPreview,
  type FieldHandle,
  type ValueKindSpec,
  nodeOfInstance,
} from "@kb/ui-sdk";
import { backToRow } from "./back-to-row";
import { useOutlineHost } from "./outline-host";
import { releaseOutlineKeyboard } from "./outline.store";
import { leaveUp, lineBeside, SECTION_FIELDS, sectionLineBeside, stepOnto } from "./section-lines";
import { rowAfter } from "./row-after";
import { ValueSlot } from "./value-slot";
import { MakeHolder } from "./section-host";
import { FieldPicker } from "./field-picker";
import { useSlotKind } from "./slot-kind";
import { arriveAt, fieldSlot, pressBlank, slotAt, slotsIn } from "./value-slot-nav";
import { HiddenFieldsChips } from "./hidden-fields-chips";
import { useRowPart } from "./row-rest";
import { usePageFields } from "./row-plan";
import { FieldForm, ClearValue, useFieldDrawing, type Form } from "./field-drawing";
import { LayoutButton } from "./row-layout-button";
import { layoutFields } from "./row-layout";
import { fieldTargetsOf } from "./field-targets";
import { pastedValues } from "./value-paste";

/**
 * The gallery loads when a field first draws as one: only a kind whose
 * preview draws at card size does (the design system), so the page's first
 * load does not carry it. Until it lands the field shows its picker, which
 * the gallery is shown open.
 */
const OptionGallery = lazy(() =>
  import("./option-gallery").then((m) => ({ default: m.OptionGallery })),
);

/** Only a field opened from a chip has a way back to it. It stays in
 * view from the moment its chip goes away, before its value takes focus. */
const CloseOpenedField = createContext<((fieldId: string) => void) | null>(null);

interface FieldsSectionProps {
  form?: Form;
  mark?: Readonly<Record<string, string>>;
  nodeId: string;
  depth: number;
  /** The row instance these fields are drawn under (the keyboard's way back). */
  instanceKey: string;
}

export interface FieldValueStackProps {
  nodeId: string;
  fieldId: string;
  fieldType: FieldType;
  values: PropValue[];
  /** What the values resolve against (the section's `GraphRead`). */
  context: FieldContext;
  readOnly: boolean;
  /** Carry out a follow from inside a value (`useFollow`). */
  onFollow: Follow;
  /**
   * The row instance the field is drawn under: where the keyboard goes when
   * it leaves the field. Absent, the field keeps it (a story, a test).
   */
  instanceKey?: string;
}

/** How many values of a field read off the graph are drawn before the rest are counted. */
const READ_DRAWN = 3;

/** How many more values there are than are drawn; nothing when that is none. */
function MoreValues({ count }: { count: number }) {
  if (count === 0) return null;
  return (
    <span className="px-1 text-label text-faint-foreground" data-values-more="true">
      +{count}
    </span>
  );
}

/**
 * The values of one field, stacked under one label.
 *
 * Props are multi-valued, and this used to render a whole FieldRow per value —
 * so a field with three values repeated its own name three times. Tana shows the
 * label once and a column of values beneath it, which is also the honest shape:
 * the label belongs to the field, not to each value.
 *
 * The stack is also the field as a whole to its slots (`FieldHandle`): it adds
 * and removes values, mints picker targets, and — for a many-valued field of
 * picked values — draws the one picker that edits them all, after the values,
 * so toggling a value off never closes the picker it was toggled in.
 *
 * Of a field read off the graph (`isReadOffGraph`) it draws the first few and
 * counts the rest: nobody chose how many there are.
 */
export function FieldValueStack({
  nodeId,
  fieldId,
  fieldType,
  values,
  context,
  readOnly,
  onFollow,
  instanceKey,
}: FieldValueStackProps) {
  const firstClearAtEnd = useContext(ClearValue) !== null;
  const { schema } = context;
  const { spec } = useSlotKind(fieldType, fieldId, schema);
  const many = cardinalityOf(schema.get(fieldId)?.props, (id) => schema.get(id)) === "many";
  const { field, pending, drop, picker, closePicker, closeNew, stackRef } = useFieldHandle({
    nodeId,
    fieldId,
    values,
    many,
    readOnly,
    picks: spec.editor === "picker",
    instanceKey,
  });
  const paste = usePasteValues({
    nodeId,
    fieldId,
    context,
    spec,
    field,
    values,
    many,
    closeNew,
  });
  const canAdd = !readOnly && many && values.length > 0 && picker === null;
  const slot = { fieldType, fieldId, context, field, onFollow };
  const drawn = isReadOffGraph(fieldId) ? values.slice(0, READ_DRAWN) : values;

  return (
    <div
      ref={stackRef}
      className={cn(
        "flex min-w-0",
        // Chips wrap on one line; every other kind stacks a value per line.
        spec.layout === "inline" ? "flex-row flex-wrap items-start gap-x-1" : "flex-col",
      )}
      data-field-values={fieldId}
      data-editing={picker !== null ? "true" : undefined}
      data-layout={spec.layout}
      onPaste={paste}
      onClick={(e) => {
        // The value owns this click, even inside the editable row text.
        e.stopPropagation();
        if (!readOnly) pressBlank(e.currentTarget, e.target);
      }}
    >
      {valueKeys(drawn).map(({ key, value }, i) => (
        <ValueItem
          key={key}
          layout={spec.layout}
          onRemove={readOnly || (i === 0 && firstClearAtEnd) ? null : () => field.remove(value)}
          onAdd={canAdd && i === values.length - 1 && pending.length === 0 ? field.addValue : null}
        >
          <ValueSlot
            value={value}
            display={formatPropValue(value, schema)}
            {...slot}
            onCommit={(next: PropValue) =>
              void browserHost().writes.updateProp(nodeId, fieldId, next, value)
            }
            onRemove={() => field.remove(value)}
          />
        </ValueItem>
      ))}

      <MoreValues count={values.length - drawn.length} />

      {values.length === 0 &&
        pending.length === 0 &&
        picker === null && (
          // The one slot an unset field shows: nobody's gesture, so it opens closed.
          <ValueSlot value={null} {...slot} onCommit={field.add} />
        )}

      {pending.map((id) => (
        // A slot a gesture opened for the next value: it opens focused.
        <ValueSlot
          key={`new-${id}`}
          value={null}
          {...slot}
          autoOpen
          placeholder="Enter to add another · Esc to finish"
          onCommit={(next: PropValue) => {
            drop(id);
            field.add(next);
          }}
          onRemove={() => drop(id)}
        />
      ))}

      {picker !== null && (
        <FieldPicker
          fieldId={fieldId}
          context={context}
          field={field}
          initialQuery={picker.query}
          onReplace={(id) => field.add({ t: "ref", v: id })}
          onClose={closePicker}
        />
      )}
    </div>
  );
}

/**
 * A paste of several lines into a many-valued field (DESIGN-UI.md → Field
 * values): one value per line (`pastedValues`), a target named by a line that
 * the field may make made first, added after the field's values as one write
 * of the page's, one undo step. Resolves to how many values it added; null
 * when the paste is not a list of values, and stays the editor's.
 */
function pasteValues(
  text: string,
  {
    nodeId,
    fieldId,
    context,
    spec,
    field,
    make,
  }: {
    make: ContextType<typeof MakeHolder>;
    nodeId: string;
    fieldId: string;
    context: FieldContext;
    spec: ValueKindSpec;
    field: FieldHandle;
  },
): Promise<number> | null {
  const creation = spec.editor === "picker" ? refCreationOf(context, fieldId) : null;
  const targets =
    spec.editor === "picker"
      ? fieldTargetsOf({
          schema: context.schema,
          outline: context.outline,
          fieldId,
          holder: nodeId,
          selected: new Set(field.values.flatMap((v) => (v.t === "ref" ? [v.v] : []))),
          ...refSearchOf(context, fieldId),
        })
      : [];
  const lines = pastedValues(text, { spec, targets, canCreate: creation !== null });
  if (lines === null) return null;
  const { writes } = browserHost();
  return writes
    .together(async (gestureWrites) => {
      await make?.(gestureWrites);
      // A target a line names that the field may make is made first.
      const made = await Promise.all(
        lines.map((line) =>
          line.kind === "value" || creation === null
            ? Promise.resolve(null)
            : gestureWrites.createRefTarget(creation, line.name),
        ),
      );
      const added = lines.flatMap((line, i): PropValue[] => {
        if (line.kind === "value") return [line.value];
        const id = made[i];
        return id === null || id === undefined ? [] : [{ t: "ref", v: id }];
      });
      await Promise.all(added.map((value) => gestureWrites.updateProp(nodeId, fieldId, value)));
      return added.length;
    })
    .then((added) => added ?? 0);
}

/**
 * The stack's paste (`pasteValues`): a paste it reads as a list of values
 * is the field's — nothing of it is typed into the editor, the slot or
 * picker it landed in closes, and the keyboard lands on the last value
 * added. Any other paste is the editor's.
 */
function usePasteValues({
  nodeId,
  fieldId,
  context,
  spec,
  field,
  values,
  many,
  closeNew,
}: {
  nodeId: string;
  fieldId: string;
  context: FieldContext;
  spec: ValueKindSpec;
  field: FieldHandle;
  values: readonly PropValue[];
  many: boolean;
  closeNew: () => void;
}) {
  const make = useContext(MakeHolder);
  return (e: React.ClipboardEvent) => {
    if (field.readOnly || !many) return;
    const text = e.clipboardData.getData("text/plain");
    const done = pasteValues(text, { nodeId, fieldId, context, spec, field, make });
    if (done === null) return;
    e.preventDefault();
    e.stopPropagation();
    closeNew();
    void done.then((added) => {
      if (added > 0) field.focusSlot(values.length + added - 1);
    });
  };
}

/**
 * A key per value that survives the others changing: its content, and which
 * occurrence of that content it is (a field may hold one value twice). An
 * index key remounted every value after a removed one — and dropped the
 * keyboard off the neighbour it had just landed on.
 */
function valueKeys(values: readonly PropValue[]): Array<{ key: string; value: PropValue }> {
  const seen = new Map<string, number>();
  return values.map((value) => {
    const content = JSON.stringify(value);
    const n = seen.get(content) ?? 0;
    seen.set(content, n + 1);
    return { key: `${content}#${n}`, value };
  });
}

/**
 * The keyboard leaves a node's fields for its row (`FieldHandle.leave`):
 * `back` and `up` select the row (`backToRow`), `down` selects the row after
 * it (`rowAfter`, drawn by outline host `host`), or is on the next its page's
 * sections draw (`sectionLineBeside`): a value at rest is a selection, and
 * its arrows stay one. Drawn under no row instance (a story, a
 * test), it stays.
 */
function leaveFields(
  nodeId: string,
  instanceKey: string | undefined,
  host: string,
  way: "up" | "down" | "back",
): void {
  if (instanceKey === undefined) return;
  // The fields over a section's outline are lines of the page: no row holds them.
  const section = document.querySelector(
    `[${SECTION_FIELDS}]${fieldsSectionOfSelector(instanceKey)}`,
  );
  if (section !== null) {
    const slots = slotsIn(section);
    const from = way === "down" ? slots.at(-1) : slots[0];
    const line = lineBeside(from ?? section, way === "down" ? 1 : -1);
    if (line !== undefined) stepOnto(line);
    else if (way !== "down") leaveUp(host);
    return;
  }
  if (way !== "down") {
    backToRow({ nodeId, instanceKey });
    return;
  }
  const next = rowAfter(instanceKey, nodeId, host);
  const below = sectionLineBeside(instanceKey, 1);
  if (next !== null) backToRow(next);
  else if (below !== null) stepOnto(below);
}

/**
 * The field as a whole, as its slots see it (`FieldHandle`): writes, the
 * picker and new slots, and the keyboard's way in and out — out of the field
 * to the row it is drawn under, and back onto a value once it redraws.
 */
function useFieldHandle({
  nodeId,
  fieldId,
  values,
  many,
  readOnly,
  picks,
  instanceKey,
}: {
  nodeId: string;
  fieldId: string;
  values: PropValue[];
  many: boolean;
  /** It may not be written here (`useFieldWrite`). */
  readOnly: boolean;
  /** Its values are picked, not typed: the next one is added in its picker. */
  picks: boolean;
  instanceKey: string | undefined;
}) {
  /**
   * Slots opened for a next value and not written yet, by a stable id each,
   * so the slot a gesture opens is a new one and takes the focus.
   */
  const [pending, setPending] = useState<readonly number[]>([]);
  const nextPending = useRef(0);
  /** The field's picker is open (a many-valued field of picked values), with a query typed. */
  const [picker, setPicker] = useState<{ query: string } | null>(null);
  /**
   * A value the keyboard lands on: once the field redraws with other values
   * than `values`, or, with null, now that it is drawn.
   */
  const [landing, setLanding] = useState<{ index: number; values: PropValue[] | null } | null>(
    null,
  );
  /** The landing already made: it is made until the field has redrawn, then once more. */
  const landed = useRef<typeof landing>(null);
  const stackRef = useRef<HTMLDivElement>(null);
  const closeOpened = useContext(CloseOpenedField);
  const host = useOutlineHost();

  useLayoutEffect(() => {
    const stack = stackRef.current;
    if (landing === null || stack === null || landed.current === landing) return;
    const slot = slotAt(stack, landing.index) ?? slotAt(stack, landing.index - 1);
    if (slot !== null) arriveAt(slot, "rest");
    if (values !== landing.values) landed.current = landing;
  }, [landing, values]);

  const make = useContext(MakeHolder);
  const add = async (value: PropValue) => {
    await browserHost().writes.together(async (writes) => {
      await make?.(writes);
      await writes.updateProp(nodeId, fieldId, value);
    });
  };

  const field: FieldHandle = {
    holder: nodeId,
    values,
    many,
    readOnly,
    add: (value) => void add(value),
    remove: (value) => removeValue(nodeId, fieldId, value),
    create: (creation, name) => browserHost().writes.createRefTarget(creation, name),
    openPicker: (query = "") => setPicker({ query }),
    addSlot: () => setPending((ids) => [...ids, (nextPending.current += 1)]),
    addValue: () =>
      picks ? setPicker({ query: "" }) : setPending((ids) => [...ids, (nextPending.current += 1)]),
    // Back from an empty field opened from its chip closes it into the chips;
    // from any other field, back is to the row.
    leave: (way) => {
      if (way === "back" && values.length === 0 && closeOpened) return closeOpened(fieldId);
      leaveFields(nodeId, instanceKey, host, way);
    },
    claimKeyboard: () =>
      releaseOutlineKeyboard(instanceKey === undefined ? nodeId : nodeOfInstance(instanceKey)),
    focusSlot: (index) => setLanding({ index, values }),
  };
  // Closed by Escape, the keyboard still in it, it hands the keyboard to the
  // field's last value; closed by a blur, the keyboard is elsewhere.
  const closePicker = () => {
    setPicker(null);
    const held = stackRef.current?.contains(document.activeElement) === true;
    if (held) setLanding({ index: values.length, values: null });
  };
  return {
    field,
    pending,
    /** The new slot `id` is written, or given up. */
    drop: (id: number) => setPending((ids) => ids.filter((x) => x !== id)),
    picker,
    closePicker,
    /** Close whatever a gesture opened for the next value: a new slot, the picker. */
    closeNew: () => {
      setPending([]);
      closePicker();
    },
    stackRef,
  };
}

function removeValue(nodeId: string, fieldId: string, value: PropValue) {
  void browserHost().writes.removeProp(nodeId, fieldId, value);
}

/** The first remove travels with the field name and icon. Extra values
 * keep their own button, as on the shared, unarranged field line. */
function fieldClear(
  nodeId: string,
  fieldId: string,
  values: readonly PropValue[],
  readOnly: boolean,
) {
  const [first] = values;
  return !readOnly && first ? (
    <ClearButton onRemove={() => removeValue(nodeId, fieldId, first)} />
  ) : null;
}

function ClearButton({ onRemove }: { onRemove: () => void }) {
  return (
    <IconButton
      label="Remove this value"
      onMouseDown={(e) => e.preventDefault()}
      icon={XIcon}
      // The keyboard's remove is Backspace on the value; this is the pointer's.
      tabIndex={-1}
      onClick={(e) => {
        e.stopPropagation();
        onRemove();
      }}
    />
  );
}

/**
 * One value in a stack, and its actions at the end of its first line
 * (`.kb-value-actions`): the "×" that takes it out and, on the field's last
 * value, the "+" that adds the next.
 */
function ValueItem({
  layout,
  onRemove,
  onAdd,
  children,
}: {
  layout: "stack" | "inline";
  /** Null: the field is read-only here, and offers no remove. */
  onRemove: (() => void) | null;
  /**
   * The last value of a many-valued field carries the "+" that adds the
   * next. Null everywhere else.
   */
  onAdd: (() => void) | null;
  children: React.ReactNode;
}) {
  const inline = layout === "inline";
  const clear = useContext(ClearValue) ?? "point";
  return (
    <div
      className={cn("group/value flex min-w-0 items-start", inline && "max-w-full")}
      data-field-value="true"
    >
      <div className={cn("min-w-0", !inline && "flex-auto")}>{children}</div>
      <span
        className="kb-value-actions"
        // Pressing one leaves the focus where it is: a value being edited goes
        // on, so its button is not moved from under the pointer.
        onMouseDown={(e) => e.preventDefault()}
      >
        {onRemove !== null &&
          clear !== "out" &&
          (inline ? (
            <ChipRemoveButton onRemove={onRemove} when={clear} />
          ) : (
            <Reveal by={clear === "always" ? null : "value"} touch="focus" className="h-6">
              <ClearButton onRemove={onRemove} />
            </Reveal>
          ))}
        {onAdd !== null && <AddValueButton onAdd={onAdd} />}
      </span>
    </div>
  );
}

/**
 * A chip's remove: a badge over its corner, so chips sit as close as tags do.
 * It is part of the chip's anatomy, as a tag chip's "×" over its mark is,
 * rather than a button after the value. The badge is small, and the target
 * round it is 24px.
 */
function ChipRemoveButton({ onRemove, when }: { onRemove: () => void; when: "point" | "always" }) {
  return (
    <Reveal
      by={when === "always" ? null : "value"}
      touch="focus"
      className="-mt-0.5 mr-1 self-start last:-mr-1"
    >
      <button
        type="button"
        tabIndex={-1}
        className={cn(
          "relative flex h-3.5 w-3.5 shrink-0 items-center justify-center",
          "after:absolute after:-inset-1.5",
          "rounded-full border border-border bg-popover text-mark-foreground hover:text-muted-foreground",
        )}
        title="Remove this value"
        aria-label="Remove this value"
        onClick={(e) => {
          e.stopPropagation();
          onRemove();
        }}
      >
        <XIcon size={7} weight="bold" aria-hidden />
      </button>
    </Reveal>
  );
}

/**
 * The mouse's way to add a value: a "+" at the end of the last value's line,
 * shown while the field is hovered or holds the focus. Adding is Enter at the
 * end of a value, or the picker, for the keyboard.
 */
function AddValueButton({ onAdd }: { onAdd: () => void }) {
  return (
    <Reveal by="field" touch="focus" className="h-6">
      <IconButton
        label="Add a value"
        icon={PlusIcon}
        tabIndex={-1}
        data-add-value="true"
        onClick={(e) => {
          e.stopPropagation();
          onAdd();
        }}
      />
    </Reveal>
  );
}

interface NodeFieldProps {
  nodeId: string;
  fieldId: string;
  /** The field's name, as the surface resolved it. */
  label: string;
  values: PropValue[];
  /** What the values resolve against (the section's `GraphRead`). */
  context: FieldContext;
  /** Indent of the label column; a card passes -1, a row its own depth. */
  depth?: number;
  /** A table cell: the column header is the label, so the row draws none. */
  valueOnly?: boolean;
  /** A field its node hides, shown because the node asked for its debug fields. */
  debug?: boolean;
  /** The row instance the field is drawn under (the keyboard's way back). */
  instanceKey?: string;
}

/**
 * One field of one node, on any surface: its row chrome and its values.
 *
 * Outline rows, table cells and board cards are three projections of the same
 * field, so they draw it with this one component and differ only in the
 * chrome they ask `FieldRow` for. Each of them used to carry its own loop of
 * "one editor per value, or one empty editor", which is how the table and the
 * cards ended up without remove and add while the outline had both.
 */
export function NodeField({
  nodeId,
  fieldId,
  label,
  values,
  context,
  depth = 0,
  valueOnly = false,
  debug = false,
  instanceKey,
}: NodeFieldProps) {
  const follow = useFollow();
  const { readOnly, withNote } = useFieldWrite(nodeId, fieldId, context.schema, valueOnly);
  const clear = fieldClear(nodeId, fieldId, values, readOnly);
  const drawing = useFieldDrawing(nodeId, fieldId, context.schema, label, clear);
  const onRow = drawing?.form === "row";
  const opened = useContext(CloseOpenedField);
  const fieldType = resolveFieldTypeById(fieldId, context.schema);
  const { icon } = useSlotKind(fieldType, fieldId, context.schema);
  const fieldNode = context.schema.get(fieldId);
  // An option field whose kind previews at card size is chosen by sight: its
  // options laid out at once (DESIGN-UI.md → Field values → option galleries).
  const card = useOptionPreview(fieldId, "card");
  const gallery =
    card !== null &&
    !valueOnly &&
    !onRow &&
    declaresOptionSet(fieldNode) &&
    cardinalityOf(fieldNode?.props, (id) => context.schema.get(id)) === "one";
  const stack = (
    <FieldValueStack
      nodeId={nodeId}
      fieldId={fieldId}
      fieldType={fieldType}
      values={values}
      context={context}
      readOnly={readOnly}
      onFollow={follow}
      instanceKey={instanceKey}
    />
  );
  return (
    <FieldRow
      depth={depth}
      valueOnly={valueOnly || onRow}
      arrange={drawing?.arrange}
      valueTitle={drawing?.title}
      className={cn(
        onRow && "kb-inline-field",
        !opened && onRow && values.length === 0 && "hidden kb-empty-field",
      )}
      icon={icon}
      ink={fieldInkOn(context.schema.get(nodeId), fieldId, context.schema)}
      fieldId={fieldId}
      label={label}
      state={refStateIn(context.schema, fieldId)}
      debug={debug}
      mismatch={values.some((v) => isValueMismatch(fieldType, v))}
      onFollow={follow}
    >
      {withNote(
        fieldId === layoutFields.rows ? (
          <LayoutButton nodeId={nodeId} />
        ) : gallery ? (
          <LazyPart fallback={stack}>
            <OptionGallery
              nodeId={nodeId}
              fieldId={fieldId}
              label={label}
              values={values}
              context={context}
              readOnly={readOnly}
              card={card}
            />
          </LazyPart>
        ) : (
          stack
        ),
      )}
    </FieldRow>
  );
}

/** Inline field rows under a node (DESIGN-RESKIN §1.4), then its hidden fields' chips. */
export function FieldsSection(section: FieldsSectionProps) {
  const { outline, schema } = useGraphRead();
  const { fields } = usePageFields(outline.get(section.nodeId), schema);
  const entries = fields.get(undefined);
  return entries ? <FieldGroup {...section} entries={entries} /> : null;
}

export function FieldGroup({
  nodeId,
  depth,
  instanceKey,
  mark,
  entries: props,
  form = "line",
}: FieldsSectionProps & { entries: ReturnType<typeof resolveVisibleProps> }) {
  const Field = useFieldEditor();
  // Field definitions come from the whole graph, never the scoped projection;
  // the section depends on the definitions and values it reads, not the graph.
  const context = useGraphRead();
  const node = context.outline.get(nodeId);
  // The fields opened from a chip are this drawn row's passing state, written nowhere.
  const [opened, setOpened] = useState<readonly string[]>([]);
  /** Where the keyboard lands once the section redraws: an opened field's value, or a closed one's chip. */
  const [landing, setLanding] = useState<{ on: "field" | "chip"; fieldId: string } | null>(null);
  const section = useRef<HTMLDivElement>(null);
  const host = useOutlineHost();
  const part = useRowPart(depth + 1);

  useLayoutEffect(() => {
    if (landing?.on !== "field" || section.current === null) return;
    const slot = fieldSlot(section.current, landing.fieldId);
    if (slot !== null) arriveAt(slot, "rest");
    setLanding(null);
  }, [landing]);

  const close = (fieldId: string) => {
    setOpened((ids) => ids.filter((id) => id !== fieldId));
    setLanding({ on: "chip", fieldId });
  };

  if (!node) return null;
  const rows = [];
  const chips = [];
  const tucked = [];
  for (const p of props) {
    const back = opened.includes(p.fieldId) ? close : null;
    if (back || p.placement === "row") {
      rows.push({ p, back });
    } else {
      const chip = { ...p, ink: fieldInkOn(node, p.fieldId, context.schema) };
      if (p.placement === "chip") chips.push(chip);
      else tucked.push(chip);
    }
  }
  const open = (fieldId: string) => {
    setOpened((ids) => [...ids, fieldId]);
    setLanding({ on: "field", fieldId });
  };

  return (
    <div
      {...mark}
      className={cn(
        "fields-section",
        form === "row" &&
          "inline-flex max-w-full flex-none flex-wrap items-start gap-x-2 align-top",
      )}
      data-field-form={form}
      {...fieldsSectionProps(nodeId, instanceKey)}
      {...part}
      aria-label={part.role === undefined ? undefined : "Fields"}
      ref={section}
    >
      <FieldForm.Provider value={form}>
        {rows.map(({ p, back }) => (
          <CloseOpenedField.Provider key={p.fieldId} value={back}>
            <Field
              nodeId={nodeId}
              fieldId={p.fieldId}
              label={p.fieldName}
              values={p.values}
              context={context}
              depth={depth}
              instanceKey={instanceKey}
              debug={p.debug ?? false}
            />
          </CloseOpenedField.Provider>
        ))}
      </FieldForm.Provider>
      {chips.length + tucked.length > 0 && (
        <HiddenFieldsChips
          chips={chips}
          tucked={tucked}
          depth={depth}
          schema={context.schema}
          landing={landing?.on === "chip" ? landing.fieldId : null}
          onLanded={() => setLanding(null)}
          onOpen={open}
          onLeave={(way) => leaveFields(nodeId, instanceKey, host, way)}
        />
      )}
    </div>
  );
}
