import { extensionNodeId, firstBool, firstStr, refValuesOf, type PropValue } from "@kb/model";
import { OUTLINE_IDS } from "@kb/outline";
import type { Contribution } from "@kb/plugin";
import type { OutlineNode } from "@kb/ui-sdk";
import type { RowPart } from "./row-plan";

export const familyId = extensionNodeId("outline");
export const layoutFields = OUTLINE_IDS.layout;
export type Destination = keyof typeof layoutFields.places;
export type Place = Exclude<Destination, "out">;
export type When = keyof typeof layoutFields.times;
export function isDestination(key: string): key is Destination {
  return Object.hasOwn(layoutFields.places, key);
}
export const destinations = Object.keys(layoutFields.places).filter(isDestination);
export const times = Object.keys(layoutFields.times).filter((key): key is When =>
  Object.hasOwn(layoutFields.times, key),
);
type Lookup = (id: string) => OutlineNode | undefined;

interface Rule {
  readonly id: string;
  readonly place: Destination | undefined;
  readonly when: When | undefined;
}
export interface Placement extends Contribution<RowPart> {
  readonly place: Destination;
  readonly when: When;
  readonly rule: Rule | undefined;
}
export interface Limit {
  readonly id?: string;
  readonly two: boolean;
}

export function fits(part: RowPart, place: Destination) {
  return place === "out" ? part.required !== true : part.places.includes(place);
}

export function option(field: string, value: string): PropValue {
  return { t: "ref", v: field + "." + value };
}

function selected<T extends string>(node: OutlineNode, field: string, options: T[]) {
  const [chosen] = refValuesOf(node, field);
  return options.find((key) => chosen === option(field, key).v);
}

/** The reference list is the layout. Unknown contributions and broken links
 * stay in the store. They close up here until their plugin returns. */
function rulesOf(owner: OutlineNode | undefined, lookup: Lookup) {
  const parts = new Map<string, Rule>();
  const limits = new Map<Place, Limit>();
  const fields = layoutFields;
  for (const id of refValuesOf(owner, fields.rows)) {
    const node = lookup(id);
    if (!node) continue;
    const part = firstStr(fields.part)(node.props);
    const place = selected(node, fields.place, destinations);
    if (part !== undefined && part !== "") {
      parts.set(part, { id, place, when: selected(node, fields.when, times) });
    } else if (place && place !== "out") {
      const two = firstBool(fields.limit)(node.props);
      if (two !== undefined) limits.set(place, { id, two });
    }
  }
  return { parts, limits };
}

export function layoutOf(entries: readonly Contribution<RowPart>[], lookup: Lookup) {
  const family = lookup(familyId);
  const { parts, limits } = rulesOf(family, lookup);
  if (!limits.has("end")) limits.set("end", { two: true });
  const placements = entries.map((entry): Placement => {
    const { value } = entry;
    const rule = value.fixed === true ? undefined : parts.get(entry.id);
    const base = value.startsOut?.(family) === true ? "out" : value.places[0];
    const requested = rule?.place;
    const place = requested && fits(value, requested) ? requested : base;
    return { ...entry, rule, place, when: rule?.when ?? value.when ?? "always" };
  });
  return { placements, limits };
}
export type RowLayout = ReturnType<typeof layoutOf>;
