import { createContext, useContext, type ReactNode } from "react";
import type { Contribution } from "@kb/plugin";
import { Reveal, type FieldRow, type SchemaIndex } from "@kb/ui-sdk";
import {
  layoutOf,
  planIn,
  type Resolved,
  layoutFields,
  type LayoutPart,
  type Lookup,
  type When,
} from "./row-layout";

export type Form = "line" | "row";
type Piece = "icon" | "name" | "clear";
interface FieldPart extends LayoutPart {
  readonly piece: Piece;
}
export const FieldForm = createContext<Form | null>(null);
export const ClearValue = createContext<When | "out">("point");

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
    part({ piece: "clear", label: "Clear", places: ["end"], when: "point", startsOut }),
  ];
}

const layouts = new WeakMap<object, Map<string, Resolved<ReturnType<typeof fieldLayout>>>>();
const forms = { line: parts("line"), row: parts("row") };
export function fieldLayout(fieldId: string, form: Form, lookup: Lookup) {
  return layoutOf(forms[form], lookup, [], fieldId);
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
export function useFieldDrawing(fieldId: string, schema: SchemaIndex, label: string) {
  const form = useContext(FieldForm);
  if (form === null) return null;
  const field = schema.get(fieldId);
  if (!field || (form === "line" && !field.props[layoutFields.rows])) return null;
  let cache = layouts.get(field);
  if (!cache) {
    cache = new Map();
    layouts.set(field, cache);
  }
  const { placements } = planIn(cache, form, schema, (lookup) =>
    fieldLayout(fieldId, form, lookup),
  );
  const clear = placements.find((p) => p.value.piece === "clear");
  const arrange: NonNullable<Parameters<typeof FieldRow>[0]["arrange"]> = ({
    icon,
    name,
    value,
  }) => {
    const at = (piece: Piece, place: "before" | "end", content: ReactNode) => {
      const part = placements.find((p) => p.value.piece === piece && p.place === place);
      return part ? shown(content, part.when) : null;
    };
    const first = at("icon", "before", icon);
    return {
      glyph: form === "line" ? first : null,
      text: (
        <>
          {form === "row" && first}
          {at("name", "before", name)}
          <ClearValue.Provider value={clear && clear.place !== "out" ? clear.when : "out"}>
            {value}
          </ClearValue.Provider>
          {at("icon", "end", icon)}
          {at("name", "end", name)}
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
