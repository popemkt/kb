/**
 * The Conditions tab: a person's tree drawn as sentences of slots, ANDed at
 * the top level, groups as boxes of their children. Every edit is a new
 * tree handed to `edit`, which writes it; this draws and decides nothing
 * about storage.
 *
 * Keyboard (docs/brainstorms/2026-10-20-query-builder → Interaction): Tab
 * and Shift-Tab move between slots (each is a button), Enter opens a slot,
 * ⌘↵ adds a condition below the one the keyboard is in, and ⌫ on a draft
 * (a row that says nothing yet) removes it.
 */
import { useMemo, useState, type ReactNode } from "react";
import { XIcon } from "@phosphor-icons/react";
import type { WireNode } from "@kb/contracts";
import { declaresOptionSet, pinnedFirst, templateFieldsOf, SYSTEM_IDS } from "@kb/model";
import type { ConditionEdge, ConditionRow } from "@kb/query";
import {
  RefName,
  refNameIn,
  refStateIn,
  cn,
  formatPropValue,
  type GraphRead,
  isSysPrefixed,
  nodeCandidates,
  OptionChip,
  optionColorOf,
  type PickerCandidate,
  type PropValue,
  resolveFieldTypeById,
  TagChip,
  tagColorOf,
  tagPalette,
} from "@kb/ui-sdk";
import { kindCandidates } from "../outline-steps";
import { valueKindOf } from "../value-kind";
import {
  ATTRIBUTE_LABELS,
  ATTRIBUTES,
  BLANK,
  childrenOf,
  insertAt,
  isFieldRow,
  type FieldRow,
  isGroupCondition,
  newGroup,
  OPERATORS,
  operandKindOf,
  operatorLabel,
  operatorOf,
  regroup,
  removeAt,
  replaceAt,
  rowForSubject,
  rowOf,
  rowValues,
  subjectOf,
  tagsOf,
  withDays,
  withExactCase,
  withOperator,
  withTarget,
  withText,
  withValues,
  withVia,
  type BuilderCondition,
  type BuilderTree,
  type Group,
  type GroupKind,
  type Line,
  type Path,
  type Subject,
} from "./model.ts";
import { neighbourSlot, slotClass } from "./slot-dom";
import { ChoiceSlot, ValuesSlot, type ValueEditing } from "./slots";

/** What every row of one builder reads: the graph, and the tree it edits. */
interface Builder {
  readonly read: GraphRead;
  readonly wireNodes: readonly WireNode[];
  readonly tree: BuilderTree;
  readonly edit: (next: BuilderTree) => void;
  /** The row the last gesture made, whose first slot opens as it is drawn; the next gesture clears it. */
  readonly opening: string | null;
  readonly open: (path: Path) => void;
}

const key = (path: Path) => path.join(".");

const GROUP_LABELS: Readonly<Record<GroupKind, string>> = {
  "any-of": "any of",
  "all-of": "all of",
  "none-of": "none of",
};
const GROUP_KINDS: readonly GroupKind[] = ["any-of", "all-of", "none-of"];

const ATTRIBUTE_ID = "\u0000attr:";

/** A subject as a picker candidate id: a field's own id, or an attribute's. */
const subjectId = (subject: Subject): string =>
  subject.t === "field" ? subject.field : `${ATTRIBUTE_ID}${subject.attr}`;

function subjectFromId(id: string): Subject {
  if (!id.startsWith(ATTRIBUTE_ID)) return { t: "field", field: id };
  const attr = ATTRIBUTES.find((a) => `${ATTRIBUTE_ID}${a}` === id);
  return attr === undefined ? { t: "field", field: id } : { t: "attr", attr };
}

/**
 * What a row may be about, in the order a person reaches for it: the
 * pinned fields (`pinnedFirst`), the fields of the tags the query already
 * names (`sys.f.fields`), then the vocabulary's own sentences, then every
 * other field. Fields are the
 * add-field step's candidates (`kindCandidates`); a `sys.*` field is not
 * offered, the type field among them: "has tag" is the sentence for it.
 */
function subjectCandidates(builder: Builder): PickerCandidate[] {
  const { schema } = builder.read;
  const fields = kindCandidates(schema, SYSTEM_IDS.field).filter((f) => !isSysPrefixed(f.id));
  const templated = new Set(templateFieldsOf(tagsOf(builder.tree), (id) => schema.get(id)));
  const attributes = ATTRIBUTES.map((attr) => ({
    id: `${ATTRIBUTE_ID}${attr}`,
    label: ATTRIBUTE_LABELS[attr],
  }));
  return pinnedFirst(
    [
      ...fields.filter((f) => templated.has(f.id)),
      ...attributes,
      ...fields.filter((f) => !templated.has(f.id)),
    ],
    (candidate) => candidate.id,
    (id) => schema.get(id),
  );
}

/** The node `id` names, as a slot that points at it draws it. */
function Named({ read, id }: { read: GraphRead; id: string }) {
  return <RefName name={refNameIn(read.schema, id)} state={refStateIn(read.schema, id)} />;
}

/** A given text as a slot names it: an empty one is `""`, so it reads as the value it is. */
const shownText = (text: string): string => (text === "" ? '""' : text);

/** An operand as its slot names it: nothing while it is not given. */
const operandLabel = (given: boolean, text: string): string => (given ? shownText(text) : "");

/**
 * A row's slots, and where they write: the row as drawn, whether its
 * operand is given (not while the line is a draft), and the line replaced.
 */
interface RowAt<R extends ConditionRow = ConditionRow> {
  readonly builder: Builder;
  readonly row: R;
  readonly line: Line;
  readonly given: boolean;
  readonly set: (next: Line) => void;
}

/** The keys a row takes: ⌘↵ adds a condition below it, ⌫ on a draft removes it. */
function rowKeys(builder: Builder, path: Path, says: boolean) {
  return (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      e.stopPropagation();
      const below = [...path.slice(0, -1), (path.at(-1) ?? 0) + 1];
      builder.edit(insertAt(builder.tree, below, BLANK));
      builder.open(below);
      return;
    }
    // A key goes to what has the keyboard: the slot it is on.
    const target = e.currentTarget.ownerDocument.activeElement;
    if (e.key === "Backspace" && !says && target?.tagName === "BUTTON") {
      e.preventDefault();
      e.stopPropagation();
      const previous = neighbourSlot(target, -1);
      builder.edit(removeAt(builder.tree, path));
      previous?.focus();
    }
  };
}

function RemoveButton({ label, onRemove }: { label: string; onRemove: () => void }) {
  return (
    <button
      type="button"
      className={cn(
        "flex h-5 w-5 shrink-0 items-center justify-center rounded-sm text-mark-foreground",
        "hover:text-muted-foreground",
      )}
      aria-label={label}
      title={label}
      data-qb-slot="remove"
      onClick={onRemove}
    >
      <XIcon size={11} weight="bold" aria-hidden />
    </button>
  );
}

/** The values a field row holds, drawn as the field draws them: option chips, node labels, text. */
function ValuesShown({
  read,
  fieldId,
  values,
}: {
  read: GraphRead;
  fieldId: string;
  values: readonly PropValue[];
}) {
  const field = read.schema.get(fieldId);
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {values.map((value) => {
        const option =
          value.t === "ref" && declaresOptionSet(field) ? read.schema.get(value.v) : undefined;
        return option === undefined ? (
          <span key={`${value.t}:${String(value.v)}`}>
            {value.t === "ref" ? <Named read={read} id={value.v} /> : valueText(read, value)}
          </span>
        ) : (
          <OptionChip
            key={option.id}
            id={option.id}
            label={refNameIn(read.schema, option.id)}
            color={optionColorOf(option, field)}
            state={refStateIn(read.schema, option.id)}
          />
        );
      })}
    </span>
  );
}

function valueText(read: GraphRead, value: PropValue): string {
  if (value.t === "bool") return value.v ? "checked" : "not checked";
  return shownText(formatPropValue(value, read.schema));
}

const valuesLabel = (read: GraphRead, values: readonly PropValue[]) =>
  values.map((v) => valueText(read, v)).join(", ");

/** How a field's values are edited: picked, typed, or toggled, by the field's own kind. */
function editingOf(read: GraphRead, fieldId: string): ValueEditing {
  const type = resolveFieldTypeById(fieldId, read.schema);
  const kind = valueKindOf(type, fieldId, read.schema.get(fieldId));
  if (kind === "ref" || kind === "option") return { t: "picked" };
  if (kind === "checkbox") return { t: "toggle" };
  return { t: "typed", type };
}

const daysOf = (values: readonly PropValue[]): number | null => {
  const [first] = values;
  return first?.t === "num" ? first.v : null;
};

/** The time zone the page's engine reads "today" in: the browser's. */
const timeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** The slots of a row about a field: the operator, then what it compares with. */
function FieldSlots(at: RowAt<FieldRow>) {
  const { builder, row, line, set } = at;
  const { read } = builder;
  const type = resolveFieldTypeById(row.field, read.schema);
  const kind = operandKindOf(type);
  const op = operatorOf(row) ?? "is";
  const opCandidates = OPERATORS[kind].map((o) => ({ id: o, label: operatorLabel(o, kind) }));
  const name = refNameIn(read.schema, row.field);
  return (
    <>
      <ChoiceSlot
        name="operator"
        label={operatorLabel(op, kind)}
        tone="operator"
        candidates={opCandidates}
        chosen={op}
        pickLabel={`Pick how ${name} compares`}
        onPick={(id) => set(withOperator(line, row.field, id))}
      />
      {(row.kind === "field-is" ||
        row.kind === "field-is-not" ||
        row.kind === "field-compares") && (
        <ValuesSlot
          name={row.kind === "field-compares" ? "value" : "values"}
          label={valuesLabel(read, rowValues(line))}
          fieldId={row.field}
          context={read}
          values={rowValues(line)}
          editing={
            row.kind === "field-compares" ? { t: "typed", type } : editingOf(read, row.field)
          }
          onValues={(values) => set(withValues(line, values))}
          placeholder="value"
          tone={declaresOptionSet(read.schema.get(row.field)) ? "chips" : "value"}
        >
          <ValuesShown read={read} fieldId={row.field} values={rowValues(line)} />
        </ValuesSlot>
      )}
      {row.kind === "field-contains" && <TextSlots {...at} row={row} />}
      {row.kind === "date-within" && <DaysSlot {...at} row={row} fieldId={row.field} civil />}
    </>
  );
}

/** The text a row matches, and whether case counts. */
function TextSlots({
  builder,
  row,
  line,
  given,
  set,
}: RowAt<Extract<ConditionRow, { kind: "text-contains" | "field-contains" }>>) {
  const values: PropValue[] = given ? [{ t: "str", v: row.text }] : [];
  return (
    <>
      <ValuesSlot
        name="text"
        label={operandLabel(given, row.text)}
        fieldId={row.kind === "field-contains" ? row.field : ""}
        context={builder.read}
        values={values}
        editing={{ t: "typed", type: "text" }}
        onValues={(next) => {
          const [first] = next;
          set(withText(line, first?.t === "str" ? first.v : null));
        }}
        placeholder="text"
      >
        {operandLabel(given, row.text)}
      </ValuesSlot>
      <button
        type="button"
        className={cn(
          slotClass("operator"),
          "font-mono",
          row.exactCase && "border-primary/40 bg-primary/10 text-foreground",
        )}
        aria-label="exact case"
        aria-pressed={row.exactCase}
        title={row.exactCase ? "Case counts" : "Case does not count"}
        data-qb-slot="case"
        onClick={() => set(withExactCase(line, !row.exactCase))}
      >
        Aa
      </button>
    </>
  );
}

/** How many days a window spans, and in which calendar it is read. */
function DaysSlot({
  builder,
  row,
  line,
  set,
  fieldId,
  civil,
}: RowAt<Extract<ConditionRow, { kind: "date-within" | "instant-within" }>> & {
  fieldId: string;
  /** A civil date (a date field), read in the person's zone; else an instant, in UTC. */
  civil: boolean;
}) {
  const values: PropValue[] = [{ t: "num", v: row.days }];
  const reading = civil
    ? `civil dates, from today in ${timeZone()}, both ends included`
    : "instants, ending now";
  return (
    <>
      <ValuesSlot
        name="days"
        label={`${row.days} days`}
        fieldId={fieldId}
        context={builder.read}
        values={values}
        editing={{ t: "typed", type: "number" }}
        onValues={(next) => {
          const days = daysOf(next);
          if (days !== null) set(withDays(line, days));
        }}
      >
        {row.days} {row.days === 1 ? "day" : "days"}
      </ValuesSlot>
      <span className="text-caption text-faint-foreground" title={reading}>
        {civil ? timeZone() : "UTC"}
      </span>
    </>
  );
}

const VIA_CHILD = "\u0000via:child";
const VIA_MENTIONS = "\u0000via:mentions";

function viaId(via: ConditionEdge): string {
  if (via.t === "child") return VIA_CHILD;
  if (via.t === "mentions") return VIA_MENTIONS;
  return via.field;
}

function viaOf(id: string): ConditionEdge {
  if (id === VIA_CHILD) return { t: "child" };
  if (id === VIA_MENTIONS) return { t: "mentions" };
  return { t: "field", field: id };
}

/** The slots of a row about a node: the node, and for under/above, the edge walked. */
function NodeSlots({
  builder,
  row,
  line,
  given,
  set,
}: RowAt<Extract<ConditionRow, { node: string }>>) {
  const { read } = builder;
  const candidates = useMemo(() => nodeCandidates(read.outline), [read.outline]);
  return (
    <>
      <ChoiceSlot
        name="node"
        label={operandLabel(given, refNameIn(read.schema, row.node))}
        tone="value"
        candidates={candidates}
        chosen={given ? row.node : undefined}
        pickLabel="Pick a node"
        placeholder="node"
        onPick={(id) => set(withTarget(line, id))}
      >
        <Named read={read} id={row.node} />
      </ChoiceSlot>
      {(row.kind === "under" || row.kind === "above") && (
        <ChoiceSlot
          name="via"
          label={viaLabel(read, row.via)}
          tone="operator"
          candidates={viaCandidates(builder)}
          chosen={viaId(row.via)}
          pickLabel="Pick what to walk"
          onPick={(id) => set(withVia(line, viaOf(id)))}
        >
          {row.via.t === "field" ? (
            <>
              via <Named read={read} id={row.via.field} />
            </>
          ) : undefined}
        </ChoiceSlot>
      )}
      {(row.kind === "under" || row.kind === "above") && row.maxHops !== undefined && (
        <span className="text-meta text-faint-foreground">
          within {row.maxHops} {row.maxHops === 1 ? "level" : "levels"}
        </span>
      )}
    </>
  );
}

function viaLabel(read: GraphRead, via: ConditionEdge): string {
  if (via.t === "child") return "via the outline";
  if (via.t === "mentions") return "via references";
  return `via ${refNameIn(read.schema, via.field)}`;
}

/** What `under` and `above` may walk: the outline, references, or any ref field. */
function viaCandidates(builder: Builder): PickerCandidate[] {
  const { schema } = builder.read;
  const refFields = kindCandidates(schema, SYSTEM_IDS.field)
    .filter((f) => !isSysPrefixed(f.id) && resolveFieldTypeById(f.id, schema) === "ref")
    .map((f) => ({ id: f.id, label: `via ${f.label}` }));
  return [
    { id: VIA_CHILD, label: "via the outline" },
    { id: VIA_MENTIONS, label: "via references" },
    ...refFields,
  ];
}

/** The tag a tag row names, picked from the add-tag step's candidates. */
function TagSlot({
  builder,
  row,
  line,
  given,
  set,
}: RowAt<Extract<ConditionRow, { kind: "has-tag" | "lacks-tag" }>>) {
  const { read, wireNodes } = builder;
  const candidates = useMemo(() => kindCandidates(read.schema, SYSTEM_IDS.tag), [read.schema]);
  const name = operandLabel(given, refNameIn(read.schema, row.tag));
  const state = refStateIn(read.schema, row.tag);
  const color = tagColorOf(row.tag, tagPalette(wireNodes));
  return (
    <ChoiceSlot
      name="tag"
      label={name}
      tone="chips"
      candidates={candidates}
      chosen={given ? row.tag : undefined}
      pickLabel="Pick a tag"
      placeholder="tag"
      onPick={(id) => set(withTarget(line, id))}
    >
      <TagChip tag={{ id: row.tag, name, state, color }} />
    </ChoiceSlot>
  );
}

/** What follows a row's subject: its operator and values, by what the row is. */
function RowSlots(at: RowAt) {
  const { row } = at;
  if (isFieldRow(row)) return <FieldSlots {...at} row={row} />;
  switch (row.kind) {
    case "has-tag":
    case "lacks-tag":
      return <TagSlot {...at} row={row} />;
    case "text-contains":
      return (
        <>
          <span className="text-meta text-faint-foreground">contains</span>
          <TextSlots {...at} row={row} />
        </>
      );
    case "instant-within":
      return (
        <>
          <span className="text-meta text-faint-foreground">in the last</span>
          <DaysSlot {...at} row={row} fieldId="" civil={false} />
        </>
      );
    case "under":
    case "above":
    case "child-of":
    case "links-to":
    case "linked-from":
      return <NodeSlots {...at} row={row} />;
    case "has-children":
      return null;
    default: {
      const _exhaustive: never = row;
      return _exhaustive;
    }
  }
}

/** One condition: its subject, then what it says of it, then its remove. */
function ConditionLine({ builder, line, path }: { builder: Builder; line: Line; path: Path }) {
  const { read } = builder;
  const subject = subjectOf(line);
  const row = rowOf(line);
  const says = line.kind !== "draft";
  const set = (next: Line) => builder.edit(replaceAt(builder.tree, path, next));
  const subjectLabel =
    subject === null
      ? ""
      : subject.t === "field"
        ? refNameIn(read.schema, subject.field)
        : ATTRIBUTE_LABELS[subject.attr];
  return (
    <div
      className="flex min-h-7 flex-wrap items-center gap-1"
      role="group"
      aria-label={subject === null ? "new condition" : `condition: ${subjectLabel}`}
      data-qb-row={key(path)}
      onKeyDown={rowKeys(builder, path, says)}
    >
      <ChoiceSlot
        name={subject?.t === "field" ? "field" : "condition"}
        label={subjectLabel}
        tone="subject"
        candidates={subjectCandidates(builder)}
        chosen={subject === null ? undefined : subjectId(subject)}
        pickLabel="Pick a field or a condition"
        placeholder="field or condition"
        autoOpen={builder.opening === key(path)}
        onPick={(id) => set(rowForSubject(subjectFromId(id), line))}
      >
        {subject?.t === "field" ? <Named read={read} id={subject.field} /> : null}
      </ChoiceSlot>
      {row !== null && <RowSlots builder={builder} row={row} line={line} given={says} set={set} />}
      <RemoveButton
        label="remove condition"
        onRemove={() => builder.edit(removeAt(builder.tree, path))}
      />
    </div>
  );
}

function AddButtons({ builder, list, size }: { builder: Builder; list: Path; size: number }) {
  const at = [...list, size];
  const add = (condition: BuilderCondition, open: Path) => {
    builder.edit(insertAt(builder.tree, at, condition));
    builder.open(open);
  };
  const button = cn(
    "rounded-sm px-1 text-meta text-faint-foreground",
    "hover:text-muted-foreground",
  );
  return (
    <div className="mt-1 flex gap-3.5">
      <button
        type="button"
        className={button}
        data-qb-slot="add-condition"
        onClick={() => add(BLANK, at)}
      >
        + condition
      </button>
      <button
        type="button"
        className={button}
        data-qb-slot="add-group"
        onClick={() => add(newGroup("any-of"), [...at, 0])}
      >
        + group
      </button>
    </div>
  );
}

/** A group: its kind, its children, and a way to add one more. */
function GroupBox({ builder, group, path }: { builder: Builder; group: Group; path: Path }) {
  const children = childrenOf(group);
  return (
    <div
      className="my-1 rounded-md border border-dashed border-foreground/15 px-2 pt-1 pb-1.5"
      role="group"
      aria-label={GROUP_LABELS[group.kind]}
      data-qb-row={key(path)}
      data-qb-group={group.kind}
    >
      <div className="mb-0.5 flex items-center gap-1">
        <ChoiceSlot
          name="group"
          label={GROUP_LABELS[group.kind]}
          tone="operator"
          candidates={GROUP_KINDS.map((kind) => ({
            id: kind,
            label: GROUP_LABELS[kind],
          }))}
          chosen={group.kind}
          pickLabel="Pick how the group combines"
          onPick={(kind) => builder.edit(replaceAt(builder.tree, path, regroup(group, kind)))}
        />
        <RemoveButton
          label="remove group"
          onRemove={() => builder.edit(removeAt(builder.tree, path))}
        />
      </div>
      <ConditionList builder={builder} list={children} path={path} />
      <AddButtons builder={builder} list={path} size={children.length} />
    </div>
  );
}

function ConditionList({
  builder,
  list,
  path,
}: {
  builder: Builder;
  list: readonly BuilderCondition[];
  path: Path;
}): ReactNode {
  return list.map((c, i) => {
    const at = [...path, i];
    return isGroupCondition(c) ? (
      <GroupBox key={key(at)} builder={builder} group={c} path={at} />
    ) : (
      <ConditionLine key={key(at)} builder={builder} line={c} path={at} />
    );
  });
}

/** The Conditions tab over `tree`, every edit handed to `edit`. */
export function ConditionsEditor({
  read,
  wireNodes,
  tree,
  edit,
}: {
  read: GraphRead;
  wireNodes: readonly WireNode[];
  tree: BuilderTree;
  edit: (next: BuilderTree) => void;
}) {
  const [opening, setOpening] = useState<string | null>(null);
  const builder: Builder = {
    read,
    wireNodes,
    tree,
    // A gesture that makes a row opens it after this; any other is past it.
    edit: (next) => {
      setOpening(null);
      edit(next);
    },
    opening,
    open: (path) => setOpening(key(path)),
  };
  return (
    <div data-qb-conditions="true">
      {tree.length === 0 && (
        <p className="py-0.5 text-meta text-faint-foreground">No conditions: every node matches.</p>
      )}
      <ConditionList builder={builder} list={tree} path={[]} />
      <AddButtons builder={builder} list={[]} size={tree.length} />
    </div>
  );
}
