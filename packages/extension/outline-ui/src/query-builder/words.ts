/**
 * A condition in words, on one line: what the builder's row shows of it, for
 * a sentence that names it (why a row was not added, DESIGN-UI.md → Adding
 * to a frame). The words are the builder's own (`model.ts`).
 */
import type { NarrowingCondition } from "@kb/query";
import {
  ATTRIBUTE_LABELS,
  isFieldRow,
  operatorLabel,
  operatorOf,
  rowValues,
  subjectOf,
  type FieldRow,
  type OperandKind,
} from "./model.ts";

/** What the words read of the graph: a node's name, and how a field's values compare. */
export interface ConditionNames {
  readonly nameOf: (id: string) => string;
  readonly kindOf: (field: string) => OperandKind;
}

type Row = Exclude<
  NarrowingCondition,
  { kind: "any-of" | "all-of" | "none-of" | "anywhere-contains" }
>;

const quoted = (text: string) => `“${text}”`;
const days = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;
const listed = (each: readonly string[], join: string) => each.join(` ${join} `);

function fieldWords(row: FieldRow, { nameOf, kindOf }: ConditionNames): string {
  const op = operatorOf(row);
  const says = op === null ? "" : operatorLabel(op, kindOf(row.field));
  const subject = `${nameOf(row.field)} ${says}`;
  if (row.kind === "date-within") return `${subject} ${days(row.days)}`;
  const values = rowValues(row).map((v) => (v.t === "ref" ? nameOf(v.v) : String(v.v)));
  if (row.kind === "field-contains") return `${subject} ${values.map(quoted).join("")}`;
  return values.length === 0 ? subject : `${subject} ${listed(values, "or")}`;
}

function rowWords(row: Row, names: ConditionNames): string {
  if (isFieldRow(row)) return fieldWords(row, names);
  const subject = subjectOf(row);
  const about = subject?.t === "attr" ? ATTRIBUTE_LABELS[subject.attr] : "";
  if (row.kind === "text-contains") return `${about} contains ${quoted(row.text)}`;
  if (row.kind === "instant-within") return `${about} in the last ${days(row.days)}`;
  if (row.kind === "has-children") return about;
  return `${about} ${names.nameOf("tag" in row ? row.tag : row.node)}`;
}

/** `condition`, as a person reads it: "Stage is Doing or Review". */
export function conditionWords(condition: NarrowingCondition, names: ConditionNames): string {
  const all = (branch: readonly NarrowingCondition[]) =>
    listed(
      branch.map((c) => conditionWords(c, names)),
      "and",
    );
  if (condition.kind === "any-of") return listed(condition.branches.map(all), "or");
  if (condition.kind === "all-of") return all(condition.conditions);
  if (condition.kind === "none-of") return `not ${listed(condition.branches.map(all), "or")}`;
  if (condition.kind === "anywhere-contains")
    return `${quoted(condition.text)} in its text or fields`;
  return rowWords(condition, names);
}
