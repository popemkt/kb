import { Arranged } from "./layout-arranged";
import { PreviewContext, usePreview } from "./layout-preview";
import { Fragment, createContext, useContext, type ReactNode } from "react";
import { TextTIcon, XIcon } from "@phosphor-icons/react";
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
    part({
      piece: "icon",
      label: "Icon",
      icon: TextTIcon,
      places: ["before", "end"],
      startsOut,
    }),
    part({
      piece: "name",
      label: "Name",
      places: ["before", "end"],
      startsOut,
      sample: ({ name }) => name,
    }),
    part({
      piece: "clear",
      kind: "button",
      label: "Clear",
      icon: XIcon,
      places: ["end"],
      when: "point",
      startsOut,
    }),
  ];
}

const layouts = new WeakMap<object, Map<string, Resolved<ReturnType<typeof fieldLayout>>>>();
const forms = { line: parts("line"), row: parts("row") };
export function fieldLayout(
  fieldId: string,
  form: Form,
  lookup: Lookup,
  changes?: readonly PlacementChange[],
) {
  return layoutOf(forms[form], lookup, [], fieldId, changes);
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
  const arranging = useContext(PreviewContext)?.field === fieldId;
  const preview = usePreview(nodeId);
  const changes = preview?.some(({ target }) => target === fieldId) === true ? preview : undefined;
  if (form === null) return null;
  const field = schema.get(fieldId);
  if (!field || (form === "line" && !arranging && !field.props[layoutFields.rows])) return null;
  let cache = layouts.get(field);
  if (!cache) {
    cache = new Map();
    layouts.set(field, cache);
  }
  const { placements } = changes
    ? fieldLayout(fieldId, form, (id) => schema.get(id), changes)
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
            {arranging ? (
              <Arranged part={{ id, quiet: when === "point", content: part }} place={place} />
            ) : (
              shown(part, when)
            )}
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
