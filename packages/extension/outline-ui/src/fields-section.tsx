import {
  Suspense,
  createContext,
  lazy,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { cardinalityOf, declaresOptionSet, type FieldType } from "@kb/model";
import { PlusIcon, XIcon } from "@phosphor-icons/react";
import {
  fieldsSectionProps,
  fieldInkOn,
  browserHost,
  cn,
  type FieldContext,
  FieldRow,
  type Follow,
  formatPropValue,
  IconButton,
  isValueMismatch,
  refCreationOf,
  refSearchOf,
  ManagedNote,
  type PropValue,
  resolveFieldTypeById,
  rowTextOf,
  useFollow,
  useFieldEditor,
  useFieldWrite,
  useGraphRead,
  useOptionPreview,
  type FieldHandle,
  type VisibleProp,
  type ValueKindSpec,
} from "@kb/ui-sdk";
import { backToRow } from "./back-to-row";
import { useOutlineHost } from "./outline-host";
import { outlineSource, releaseOutlineKeyboard, useOutlineStore } from "./outline.store";
import { rowAfter } from "./row-after";
import { ValueSlot } from "./value-slot";
import { FieldPicker } from "./field-picker";
import { useSlotKind } from "./slot-kind";
import { arriveAt, fieldSlot, slotAt } from "./value-slot-nav";
import { HiddenFieldsChips } from "./hidden-fields-chips";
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

/**
 * Close a field opened from its node's hidden fields back into them, or
 * one opened from an inline value back to the row (DESIGN-UI.md → Field
 * values → hidden fields chips, inline fields): the way back from such a
 * field while it is empty. True when `fieldId` was one, and closed.
 * Absent, no field under it was opened from a chip or an inline value.
 */
const CloseOpenedField = createContext<((fieldId: string) => boolean) | null>(null);

interface FieldsSectionProps {
  nodeId: string;
  depth: number;
  /** The row instance these fields are drawn under (the keyboard's way back). */
  instanceKey: string;
  /** The node's visible fields, resolved once by its row (DESIGN-UI.md → Field values). */
  props: VisibleProp[];
  /** The fields drawn on the node's own line (form inline): left out of the rows. */
  inline: ReadonlySet<string>;
  /**
   * The fields opened from a chip or an inline value: this drawn row's
   * passing state, written nowhere, owned by the row (the inline values
   * live on its line, the section cannot reach them).
   */
  opened: ReadonlySet<string>;
  /** Open a field as a row: a chip's press, or an inline value's. */
  onOpen: (fieldId: string, from: "chip" | "inline") => void;
  /** Close a field opened from a chip; true when it was one. The keyboard's way back is the row's to say. */
  onClose: (fieldId: string) => boolean;
  /** Where the keyboard lands once the section redraws: an opened field's value, or a closed one's chip. */
  landing: { on: "field" | "chip"; fieldId: string } | null;
  /** The landing was made (or its field is gone). */
  onLanded: () => void;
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
  const { schema } = context;
  const { spec } = useSlotKind(fieldType, fieldId, schema);
  const many = cardinalityOf(schema.get(fieldId)?.props, (id) => schema.get(id)) === "many";
  const { field, pending, setPending, picking, pickerQuery, setPicking, stackRef } = useFieldHandle(
    { nodeId, fieldId, values, many, picks: spec.editor === "picker", instanceKey },
  );
  const drop = (id: number) => setPending((ids) => ids.filter((x) => x !== id));
  const paste = usePasteValues({
    nodeId,
    fieldId,
    context,
    spec,
    field,
    values,
    many,
    readOnly,
    setPending,
    setPicking,
  });
  const canAdd = !readOnly && many && values.length > 0 && !picking;

  return (
    <div
      ref={stackRef}
      className={cn(
        "flex min-w-0",
        // Chips wrap on one line; every other kind stacks a value per line.
        spec.layout === "inline" ? "flex-row flex-wrap items-start gap-x-1" : "flex-col",
      )}
      data-field-values={fieldId}
      data-layout={spec.layout}
      onPaste={paste}
    >
      {valueKeys(values).map(({ key, value }, i) => (
        <ValueItem
          key={key}
          layout={spec.layout}
          onRemove={readOnly ? null : () => field.remove(value)}
          onAdd={canAdd && i === values.length - 1 && pending.length === 0 ? field.addValue : null}
        >
          <ValueSlot
            value={value}
            display={formatPropValue(value, schema)}
            fieldType={fieldType}
            fieldId={fieldId}
            context={context}
            field={field}
            onFollow={onFollow}
            onCommit={(next: PropValue) =>
              void browserHost().writes.updateProp(nodeId, fieldId, next, value)
            }
            onRemove={() => field.remove(value)}
          />
        </ValueItem>
      ))}

      {values.length === 0 &&
        pending.length === 0 &&
        !picking && (
          // The one slot an unset field shows: nobody's gesture, so it opens closed.
          <ValueSlot
            value={null}
            fieldType={fieldType}
            fieldId={fieldId}
            context={context}
            field={field}
            onFollow={onFollow}
            onCommit={field.add}
          />
        )}

      {pending.map((id) => (
        // A slot a gesture opened for the next value: it opens focused.
        <ValueSlot
          key={`new-${id}`}
          value={null}
          fieldType={fieldType}
          fieldId={fieldId}
          autoOpen
          placeholder="Enter to add another · Esc to finish"
          context={context}
          field={field}
          onFollow={onFollow}
          onCommit={(next: PropValue) => {
            drop(id);
            field.add(next);
          }}
          onRemove={() => drop(id)}
        />
      ))}

      {picking && (
        <FieldPicker
          fieldId={fieldId}
          context={context}
          field={field}
          initialQuery={pickerQuery}
          onReplace={(id) => field.add({ t: "ref", v: id })}
          onClose={() => setPicking(false)}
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
  }: {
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
  readOnly,
  setPending,
  setPicking,
}: {
  nodeId: string;
  fieldId: string;
  context: FieldContext;
  spec: ValueKindSpec;
  field: FieldHandle;
  values: readonly PropValue[];
  many: boolean;
  readOnly: boolean;
  setPending: (ids: readonly number[]) => void;
  setPicking: (open: boolean) => void;
}) {
  return (e: React.ClipboardEvent) => {
    if (readOnly || !many) return;
    const text = e.clipboardData.getData("text/plain");
    const done = pasteValues(text, { nodeId, fieldId, context, spec, field });
    if (done === null) return;
    e.preventDefault();
    e.stopPropagation();
    setPending([]);
    setPicking(false);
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
 * `back` goes back to the row from the focused value (`backToRow`), `up`
 * edits its text at the end, `down` edits the row after it (`rowAfter`,
 * drawn by outline host `host`). Drawn under no row instance (a story, a
 * test), it stays.
 */
function leaveFields(
  nodeId: string,
  instanceKey: string | undefined,
  host: string,
  way: "up" | "down" | "back",
): void {
  if (instanceKey === undefined) return;
  const s = useOutlineStore.getState();
  if (way === "back") backToRow(document.activeElement, nodeId, instanceKey);
  else if (way === "up")
    s.activateNode(nodeId, rowTextOf(outlineSource(), nodeId).text.length, instanceKey);
  else {
    const next = rowAfter(instanceKey, nodeId, host);
    if (next !== null) s.activateNode(next.nodeId, 0, next.instanceKey);
  }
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
  picks,
  instanceKey,
}: {
  nodeId: string;
  fieldId: string;
  values: PropValue[];
  many: boolean;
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
  /** A value the keyboard lands on once the field redraws with new values. */
  const [landing, setLanding] = useState<{ index: number; values: PropValue[] } | null>(null);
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

  const field: FieldHandle = {
    holder: nodeId,
    values,
    many,
    add: (value) => void browserHost().writes.updateProp(nodeId, fieldId, value),
    remove: (value) => void browserHost().writes.removeProp(nodeId, fieldId, value),
    create: (creation, name) => browserHost().writes.createRefTarget(creation, name),
    openPicker: (query = "") => setPicker({ query }),
    addSlot: () => setPending((ids) => [...ids, (nextPending.current += 1)]),
    addValue: () =>
      picks ? setPicker({ query: "" }) : setPending((ids) => [...ids, (nextPending.current += 1)]),
    // Back from an empty field opened from its chip closes it into the chips
    // (one opened from an inline value, back to the row); from any other
    // field, back is to the row.
    leave: (way) => {
      if (way === "back" && values.length === 0 && closeOpened?.(fieldId) === true) return;
      leaveFields(nodeId, instanceKey, host, way);
    },
    claimKeyboard: releaseOutlineKeyboard,
    focusSlot: (index) => setLanding({ index, values }),
  };
  return {
    field,
    pending,
    setPending,
    picking: picker !== null,
    pickerQuery: picker?.query,
    setPicking: (open: boolean) => setPicker(open ? { query: "" } : null),
    stackRef,
  };
}

/** One value in a stack, with the hover "×" that removes it. */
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
  return (
    <div
      className={cn(
        "group/value flex min-w-0 items-start",
        inline ? "relative max-w-full gap-0.5" : "gap-1",
      )}
      data-field-value="true"
    >
      <div className={cn("min-w-0", !inline && "flex-1")}>{children}</div>
      {onRemove !== null &&
        (inline ? (
          <ChipRemoveButton onRemove={onRemove} />
        ) : (
          <ValueAction>
            <IconButton
              label="Remove this value"
              icon={XIcon}
              // The keyboard's remove is Backspace on the value; this is the mouse's.
              tabIndex={-1}
              className="opacity-0 group-hover/value:opacity-100 focus-visible:opacity-100"
              onClick={(e) => {
                e.stopPropagation();
                onRemove();
              }}
            />
          </ValueAction>
        ))}
      {onAdd !== null && <AddValueButton onAdd={onAdd} />}
    </div>
  );
}

/**
 * The slot a value's trailing action sits in: one text line tall (the `h-6`
 * the label column is aligned to), its button centred on it. Remove and add
 * both sit in it, so they share a line whichever of them a value shows.
 */
function ValueAction({
  zeroWidth = false,
  children,
}: {
  zeroWidth?: boolean;
  children: React.ReactNode;
}) {
  return (
    <span className={cn("flex h-6 shrink-0 items-center", zeroWidth && "w-0")}>{children}</span>
  );
}

/**
 * A chip's remove: a badge over its corner, so chips sit as close as tags do.
 * It is part of the chip's anatomy, as a tag chip's "×" over its mark is,
 * rather than a button in the value's trailing space.
 */
function ChipRemoveButton({ onRemove }: { onRemove: () => void }) {
  return (
    <button
      type="button"
      tabIndex={-1}
      className={cn(
        "absolute -right-1 -top-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center",
        "rounded-full border border-border bg-popover text-foreground/40 hover:text-foreground/70",
        "opacity-0 transition-opacity group-hover/value:opacity-100 focus-visible:opacity-100",
        "focus-visible:ring-2 focus-visible:ring-primary/60 outline-none",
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
  );
}

/**
 * The mouse's way to add a value: a "+" in the trailing space of the last
 * value, shown while the field is hovered or holds the focus. Its slot is
 * zero-width, so it costs no line and no width — adding is Enter at the end
 * of a value, or the picker, for the keyboard.
 */
function AddValueButton({ onAdd }: { onAdd: () => void }) {
  return (
    <ValueAction zeroWidth>
      <IconButton
        label="Add a value"
        icon={PlusIcon}
        tabIndex={-1}
        className={cn(
          "opacity-0 group-hover/field:opacity-100 group-focus-within/field:opacity-100",
          "focus-visible:opacity-100",
        )}
        data-add-value="true"
        onClick={(e) => {
          e.stopPropagation();
          onAdd();
        }}
      />
    </ValueAction>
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
  /** A field whose form draws the value only: the row keeps its glyph, and draws no name. */
  labelHidden?: boolean;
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
  labelHidden = false,
  debug = false,
  instanceKey,
}: NodeFieldProps) {
  const follow = useFollow();
  const fieldType = resolveFieldTypeById(fieldId, context.schema);
  const { icon } = useSlotKind(fieldType, fieldId, context.schema);
  const fieldNode = context.schema.get(fieldId);
  const { readOnly, managed } = useFieldWrite(nodeId, fieldId, context.schema);
  // An option field whose kind previews at card size is chosen by sight: its
  // options laid out at once (DESIGN-UI.md → Field values → option galleries).
  const card = useOptionPreview(fieldId, "card");
  const gallery =
    card !== null &&
    !valueOnly &&
    !labelHidden &&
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
      valueOnly={valueOnly}
      labelHidden={labelHidden}
      icon={icon}
      ink={fieldInkOn(context.schema.get(nodeId), fieldId, context.schema)}
      fieldId={fieldId}
      label={label}
      debug={debug}
      mismatch={values.some((v) => isValueMismatch(fieldType, v))}
      onFollow={follow}
    >
      {gallery ? (
        <Suspense fallback={stack}>
          <OptionGallery
            nodeId={nodeId}
            fieldId={fieldId}
            label={label}
            values={values}
            context={context}
            readOnly={readOnly}
            card={card}
          />
        </Suspense>
      ) : (
        stack
      )}
      {managed !== null && <ManagedNote managed={managed} />}
    </FieldRow>
  );
}

/** Inline field rows under a node (DESIGN-RESKIN §1.4), then its hidden fields' chips. */
export function FieldsSection({
  nodeId,
  depth,
  instanceKey,
  props,
  inline,
  opened,
  onOpen,
  onClose,
  landing,
  onLanded,
}: FieldsSectionProps) {
  const Field = useFieldEditor();
  // Field definitions come from the whole graph, never the scoped projection;
  // the section depends on the definitions and values it reads, not the graph.
  const context = useGraphRead();
  const node = context.outline.get(nodeId);
  const section = useRef<HTMLDivElement>(null);
  const host = useOutlineHost();

  useLayoutEffect(() => {
    if (landing?.on !== "field" || section.current === null) return;
    const slot = fieldSlot(section.current, landing.fieldId);
    if (slot !== null) arriveAt(slot, "rest");
    onLanded();
  }, [landing, onLanded]);

  if (!node || props.length === 0) return null;
  // A row the node's show places, unless its form draws it on the node's
  // own line; a field opened from a chip or an inline value draws as its
  // labelled row, the field's normal editor, whatever its form says.
  const rows = props.filter(
    (p) => (p.placement === "row" && !inline.has(p.fieldId)) || opened.has(p.fieldId),
  );
  const closed = (placement: "chip" | "tucked") =>
    props
      .filter((p) => p.placement === placement && !opened.has(p.fieldId))
      .map((p) => ({ ...p, ink: fieldInkOn(node, p.fieldId, context.schema) }));
  const chips = closed("chip");
  const tucked = closed("tucked");

  return (
    <div className="fields-section" {...fieldsSectionProps(nodeId, instanceKey)} ref={section}>
      <CloseOpenedField.Provider value={onClose}>
        {rows.map((p) => (
          <Field
            key={p.fieldId}
            nodeId={nodeId}
            fieldId={p.fieldId}
            label={p.fieldName}
            values={p.values}
            context={context}
            depth={depth}
            instanceKey={instanceKey}
            debug={p.debug ?? false}
            labelHidden={p.form === "value" && !opened.has(p.fieldId)}
          />
        ))}
      </CloseOpenedField.Provider>
      {chips.length + tucked.length > 0 && (
        <HiddenFieldsChips
          chips={chips}
          tucked={tucked}
          depth={depth}
          schema={context.schema}
          landing={landing?.on === "chip" ? landing.fieldId : null}
          onLanded={onLanded}
          onOpen={(fieldId) => onOpen(fieldId, "chip")}
          onLeave={(way) => leaveFields(nodeId, instanceKey, host, way)}
        />
      )}
    </div>
  );
}
