import { PreviewContext, usePreview } from "./layout-preview";
import { Fragment, createContext, useContext, type ReactNode } from "react";
import type { Contribution } from "@kb/plugin";
import { Reveal, type FieldRow, type SchemaIndex } from "@kb/ui-sdk";
import {
  layoutOf,
  planIn,
  type Resolved,
  layoutFields,
  type LayoutPart,
  type Lookup,
  type PlacementChange,
  type When,
} from "./row-layout";

export type Form = "line" | "row";
type Piece = "icon" | "name" | "clear";
interface FieldPart extends LayoutPart {
  readonly piece: Piece;
}
export const FieldForm = createContext<Form | null>(null);
type Clear = When | "out";
export const ClearValue = createContext<Clear | null>(null);

function parts(form: Form): Contribution<FieldPart>[] {
  const startsOut = () => form === "row";
  const part = (value: FieldPart): Contribution<FieldPart> => ({
    owner: "outline",
    id: form + "." + value.piece,
    aliases: [],
    value,
  });
  return [
    part({ piece: "icon", label: "Icon", places: ["before", "end"], startsOut }),
    part({ piece: "name", label: "Name", places: ["before", "end"], startsOut }),
    part({
      piece: "clear",
      kind: "button",
      label: "Clear",
      places: ["end"],
      when: "point",
      startsOut,
    }),
  ];
}

const layouts = new WeakMap<object, Map<string, Resolved<ReturnType<typeof fieldLayout>>>>();
const forms = { line: parts("line"), row: parts("row") };
export function fieldLayout(fieldId: string, form: Form, lookup: Lookup, change?: PlacementChange) {
  return layoutOf(forms[form], lookup, [], fieldId, change);
}

function shown(content: ReactNode, when: When) {
  return when === "point" ? (
    <Reveal by="field" touch="focus">
      {content}
    </Reveal>
  ) : (
    content
  );
}

/** A field keeps its own value editor and clear operation in both forms.
 * Outside the outline and on an unchanged field line, keep the shared row. */
export function useFieldDrawing(
  nodeId: string,
  fieldId: string,
  schema: SchemaIndex,
  label: string,
  clearButton: ReactNode,
) {
  const form = useContext(FieldForm);
  const preview = useContext(PreviewContext);
  const change = usePreview(nodeId, (move) => move.target === fieldId);
  const handle = preview?.target === fieldId ? preview.handle : undefined;
  if (form === null) return null;
  const field = schema.get(fieldId);
  if (!field || (form === "line" && !handle && !field.props[layoutFields.rows])) return null;
  let cache = layouts.get(field);
  if (!cache) {
    cache = new Map();
    layouts.set(field, cache);
  }
  const { placements } = change
    ? fieldLayout(fieldId, form, (id) => schema.get(id), change)
    : planIn(cache, form, schema, (lookup) => fieldLayout(fieldId, form, lookup));
  const clear = placements.find((p) => p.value.piece === "clear");
  const control = clear?.place === "end" ? clear.when : "out";
  const arrange: NonNullable<Parameters<typeof FieldRow>[0]["arrange"]> = ({
    icon,
    name,
    value,
  }) => {
    const at = (place: "before" | "end") =>
      placements.flatMap(({ id, value: { piece }, place: where, when }) => {
        if (place !== where) return [];
        const part = { icon, name, clear: clearButton }[piece];
        if (part === null || part === undefined) return [];
        return [
          <Fragment key={id}>
            {handle
              ? handle(nodeId, { id, place, quiet: when === "point" }, part)
              : shown(part, when)}
          </Fragment>,
        ];
      });
    const before = at("before");
    const glyph =
      form === "line" && placements.find((p) => p.place === "before")?.value.piece === "icon"
        ? before.shift()
        : null;
    return {
      glyph,
      text: (
        <>
          {before}
          <ClearValue.Provider value={control}>{value}</ClearValue.Provider>
          {at("end")}
        </>
      ),
    };
  };
  return {
    form,
    arrange,
    title: placements.some((p) => p.value.piece === "name" && p.place === "out")
      ? label
      : undefined,
  };
}
