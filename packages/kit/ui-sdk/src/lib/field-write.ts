/**
 * How a field row may be written, as the page draws it (DESIGN-UI.md →
 * Node-scoped commands → a managed field edits after one step). The write
 * rule is `@kb/model`'s `fieldWriting`; this is its one reading on the
 * page, so every editor of a field — the outline's, and a family's own
 * row — shows it the same way.
 *
 * A field a family manages (`sys.f.managedBy`) shows its values at rest,
 * under a note naming the family (`ManagedNote`), and a person edits them
 * after one deliberate step. That is friction, not a lock: the commit
 * admits the person's write as it would the family's, and the family's
 * constraints judge both (DESIGN.md → Data-plane freedom). Where only the
 * values are drawn, as in a table's cell, there is no place for the note, so
 * the field stays at rest there and its node's own page has the step.
 */
import { browserHost } from "../host";
import { Fragment, createElement, useState, type ReactNode } from "react";
import { ManagedNote } from "../components/managed-field";
import { writeHelp } from "./refusal";
import { fieldWriting } from "@kb/model";
import { formatPropValue } from "./graph-view";
import type { SchemaIndex } from "./schema";

/** A managed field's family, and the step that lets a person edit it. */
export interface ManagedWrite {
  /** The family's name, as the graph labels it. */
  readonly by: string;
  /** Whether the person has taken the step, so the row edits now. */
  readonly editing: boolean;
  readonly setEditing: (editing: boolean) => void;
}

/** One field row's writing, now. */
interface FieldWrite {
  /** Whether the row draws its values without editing them. */
  readonly readOnly: boolean;
  /** What keeps the value at rest and the step the person can take. */
  readonly withNote: (value: ReactNode) => ReactNode;
}

const alone = (value: ReactNode) => value;

/** How the row of `fieldId` on `nodeId` may be written; the step is the row's own. */
export function useFieldWrite(
  nodeId: string,
  fieldId: string,
  schema: SchemaIndex,
  valueOnly = false,
): FieldWrite {
  const [editing, setEditing] = useState(false);
  const nodeOf = schema.get;
  const node = schema.get(nodeId);
  if (browserHost().rules.gesture({ kind: "value", id: nodeId, field: fieldId }, nodeOf) !== null) {
    const note = writeHelp()?.mark(nodeId, fieldId);
    return {
      readOnly: true,
      withNote:
        note !== null && note !== undefined
          ? (value) =>
              createElement(
                "div",
                { tabIndex: -1, className: "group/field relative max-w-full w-fit pr-6" },
                value,
                note,
              )
          : alone,
    };
  }
  const writing = fieldWriting(node ?? { id: nodeId }, fieldId, schema.get(fieldId));
  if (writing.kind !== "managed") return { readOnly: writing.kind === "closed", withNote: alone };
  if (valueOnly) return { readOnly: true, withNote: alone };
  const by = formatPropValue({ t: "ref", v: writing.family }, schema);
  return {
    readOnly: !editing,
    withNote: (value) =>
      createElement(
        Fragment,
        null,
        value,
        createElement(ManagedNote, { managed: { by, editing, setEditing } }),
      ),
  };
}
