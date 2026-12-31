import {
  compareRootOrder,
  rankBetween,
  rankForInsert,
  extensionNodeId,
  SYSTEM_IDS,
  fieldShowOf,
  firstBool,
  firstStr,
  refValuesOf,
  type PropValue,
} from "@kb/model";
import { OUTLINE_IDS } from "@kb/outline";
import type { Contribution } from "@kb/plugin";
import type { OutlineNode, SchemaIndex } from "@kb/ui-sdk";
import type { ComponentType } from "react";

export const familyId = extensionNodeId("outline");
export const layoutFields = OUTLINE_IDS.layout;
export type Destination = keyof typeof layoutFields.places;
export type Place = Exclude<Destination, "out">;
export type When = keyof typeof layoutFields.times;
/** These places take vertical space, so their parts cannot wait for a pointer. */
export function onOwnLine(place: Destination) {
  return place === "under" || place === "below";
}

export function isDestination(key: string): key is Destination {
  return Object.hasOwn(layoutFields.places, key);
}
export const destinations = Object.keys(layoutFields.places).filter(isDestination);
export const times = Object.keys(layoutFields.times).filter((key): key is When =>
  Object.hasOwn(layoutFields.times, key),
);
export type Lookup = (id: string) => OutlineNode | undefined;

export interface Resolved<T> {
  readonly dependencies: Map<string, OutlineNode | undefined>;
  readonly value: T;
}

/** Re-read every dependency through each row's graph reader on a hit,
 * so changing a shared rule reaches all rows that drew it. */
export function planIn<T>(
  cache: Map<string, Resolved<T>>,
  key: string,
  schema: SchemaIndex,
  build: (lookup: Lookup) => T,
): T {
  const kept = cache.get(key);
  if (kept && current(kept, schema)) return kept.value;
  const dependencies = new Map<string, OutlineNode | undefined>();
  const value = build((id) => {
    const definition = schema.get(id);
    dependencies.set(id, definition);
    return definition;
  });
  cache.set(key, { dependencies, value });
  return value;
}

function current(plan: Resolved<unknown>, schema: SchemaIndex) {
  for (const [id, definition] of plan.dependencies) {
    if (schema.get(id) !== definition) return false;
  }
  return true;
}

export interface LayoutPart {
  readonly kind?: "info" | "button" | "field";
  readonly label: string;
  /** What its button shows, to know it by in a list. */
  readonly icon?: ComponentType<{ readonly size?: number }>;
  readonly required?: boolean;
  readonly when?: When;
  readonly startsOut?: (family: OutlineNode | undefined) => boolean;
  readonly fixed?: boolean;
  readonly titlePlace?: Place;
  /** A field inherits the Fields part until it has a choice of its own. */
  readonly fieldId?: string;
  readonly group?: string;
  /** The first place is where the part starts. */
  readonly places: readonly [Place, ...Place[]];
}

interface Rule {
  readonly rank?: string | undefined;
  readonly show?: string | undefined;
  readonly id: string;
  readonly place: Destination | undefined;
  readonly when: When | undefined;
}
export interface Placement<P extends LayoutPart = LayoutPart> extends Contribution<P> {
  readonly place: Destination;
  readonly rank: string | undefined;
  readonly order: string;
  /** Keep the preference even on its own line, for a later move back. */
  readonly when: When;
  readonly rule: Rule | undefined;
  readonly title: Destination;
  readonly show: string | undefined;
}
export interface PlacementChange {
  readonly target: string;
  readonly id: string;
  readonly place: Destination;
  readonly rank: string;
}
export interface SlotOptions {
  readonly id?: string;
  readonly two: boolean;
}

export function fits(part: LayoutPart, place: Destination) {
  return place === "out" ? part.required !== true : part.places.includes(place);
}

export function option(field: string, value: string): PropValue {
  return { t: "ref", v: field + "." + value };
}

function selected<T extends string>(node: OutlineNode, field: string, options: readonly T[]) {
  const [chosen] = refValuesOf(node, field);
  return options.find((key) => chosen === option(field, key).v);
}

/** On the field itself, only its two forms are choices. */
export function fieldPlace(field: OutlineNode | undefined) {
  return field && selected(field, layoutFields.place, ["after", "below"] as const);
}

/** The reference list is the layout. Unknown contributions and broken links
 * stay in the store. They close up here until their plugin returns. */
function rulesOf(owner: OutlineNode | undefined, lookup: Lookup) {
  const parts = new Map<string, Rule>();
  const slots = new Map<Place, SlotOptions>();
  const fields = layoutFields;
  for (const id of refValuesOf(owner, fields.rows)) {
    const node = lookup(id);
    if (!node) continue;
    const part = firstStr(fields.part)(node.props);
    const place = selected(node, fields.place, destinations);
    if (part !== undefined && part !== "") {
      parts.set(part, {
        id,
        place,
        rank: firstStr(fields.rank)(node.props),
        when: selected(node, fields.when, times),
        show: refValuesOf(node, SYSTEM_IDS.showField)[0],
      });
    } else if (place && place !== "out") {
      const two = firstBool(fields.limit)(node.props);
      if (two !== undefined) slots.set(place, { id, two });
    }
  }
  return { parts, slots };
}

function defaultPlace(
  part: LayoutPart,
  lookup: Lookup,
  parent: Placement | undefined,
  family: OutlineNode | undefined,
) {
  const field = part.fieldId === undefined ? undefined : fieldPlace(lookup(part.fieldId));
  return field ?? parent?.place ?? (part.startsOut?.(family) === true ? "out" : part.places[0]);
}

function previewChange(
  layers: ReturnType<typeof rulesOf>[],
  owners: string[],
  change: PlacementChange,
) {
  const layer = layers[owners.indexOf(change.target)];
  const previous = layer?.parts.get(change.id);
  layer?.parts.set(change.id, {
    id: previous?.id ?? "",
    when: previous?.when,
    show: previous?.show,
    place: change.place,
    rank: change.rank,
  });
}

/** Give each registered part one interval. Expanding Fields uses space
 * inside its interval and never shifts the plugin that follows it. */
function registrationOrder() {
  let registered: string | undefined;
  let last: string | undefined;
  return (group: string | undefined) => {
    if (group === undefined) {
      registered = rankBetween(registered);
      last = registered;
    } else last = rankBetween(last, rankBetween(registered));
    return last;
  };
}

/** Earlier tags win each choice separately, in kb's order for inherited
 * settings. The editor writes only to the first layer it is editing. */
export function layoutOf<P extends LayoutPart>(
  entries: readonly Contribution<P>[],
  lookup: Lookup,
  tags: readonly string[] = [],
  source = familyId,
  change?: PlacementChange,
) {
  const family = lookup(source);
  const defaults = rulesOf(family, lookup);
  const layers = [...tags.map((tag) => rulesOf(lookup(tag), lookup)), defaults];
  if (change) previewChange(layers, [...tags, source], change);
  const own = layers[0] ?? defaults;
  const slots = new Map<Place, SlotOptions>();
  for (const place of destinations) {
    if (place === "out") continue;
    const local = own.slots.get(place);
    const resolved = layers.find((layer) => layer.slots.has(place))?.slots.get(place);
    if (resolved || place === "end") slots.set(place, local ?? { two: resolved?.two ?? true });
  }
  const groups = new Map<string, Placement<P>>();
  const showByField = new Map<string, ReturnType<typeof fieldShowOf>>();
  const separate = new Set<string>();
  const fallback = registrationOrder();
  const placements = entries.map((entry): Placement<P> => {
    const { id, value } = entry;
    const rules = value.fixed === true ? [] : layers.map((layer) => layer.parts.get(id));
    const position = rules.find((rule) => rule?.place !== undefined && fits(value, rule.place));
    const requested = position?.place;
    const rank = position?.rank;
    const parent = value.group === undefined ? undefined : groups.get(value.group);
    const order = fallback(value.group);
    const when =
      rules.find((rule) => rule?.when !== undefined)?.when ??
      parent?.when ??
      value.when ??
      "always";
    const show = rules.find((rule) => rule?.show !== undefined)?.show;
    const place = requested ?? defaultPlace(value, lookup, parent, family);
    if (value.fieldId !== undefined) {
      if (show !== undefined)
        showByField.set(
          value.fieldId,
          fieldShowOf({ [SYSTEM_IDS.showField]: [{ t: "ref", v: show }] }),
        );
      if (
        parent &&
        (rank !== undefined ||
          parent.place !== place ||
          (!onOwnLine(place) && parent.when !== when))
      )
        separate.add(value.fieldId);
    }
    const title = titlePlace(value, place, requested !== undefined);
    const resolved = {
      ...entry,
      rule: rules[0],
      place,
      rank,
      order: rank ?? order,
      when,
      title,
      show,
    };
    groups.set(id, resolved);
    return resolved;
  });
  return {
    placements: placements.some((p) => p.rank !== undefined)
      ? placements.toSorted(compareRootOrder)
      : placements,
    applies: (move: PlacementChange) => {
      const index = move.target === source ? tags.length : tags.indexOf(move.target);
      const part = groups.get(move.id);
      if (!part || index < 0) return false;
      for (const layer of layers.slice(0, index)) {
        const place = layer.parts.get(move.id)?.place;
        if (place && fits(part.value, place)) return false;
      }
      return true;
    },
    slots,
    separate,
    showByField,
    target: tags[0] ?? source,
  };
}

/** A place that shows two parts keeps one that must show first, wherever it is ranked. */
export function leads({ slots }: RowLayout, { value }: Contribution<LayoutPart>, place: Place) {
  return value.required === true && slots.get(place)?.two === true;
}

/** What is in a place, in the order it shows. */
export function shownIn(layout: RowLayout, place: Place) {
  const parts = layout.placements.filter(
    (part) => part.value.fixed !== true && part.place === place,
  );
  const first = (part: Placement) => leads(layout, part, place);
  return [...parts.filter(first), ...parts.filter((part) => !first(part))];
}

/** Only the moved part is written, even between two inherited neighbours. */
export function rankAt(
  placements: readonly Placement[],
  id: string,
  place: Destination,
  before?: string,
) {
  const others = placements.filter(
    (p) => p.place === place && p.id !== id && p.value.fixed !== true,
  );
  const at = others.findIndex((p) => p.id === before);
  return rankForInsert(others, at < 0 ? others.length : at);
}

/** A value left out of a list is still available on its page. A title has
 * neither gutter, so the provider's first fitting place takes their parts. */
function titlePlace(value: LayoutPart, place: Destination, moved: boolean): Destination {
  if (place === "gutter" || place === "rightGutter" || place === "out") {
    if (value.startsOut && !moved) return "out";
    return (
      value.titlePlace ?? value.places.find((p) => p !== "gutter" && p !== "rightGutter") ?? "out"
    );
  }
  return !moved ? (value.titlePlace ?? place) : place;
}

export type RowLayout<P extends LayoutPart = LayoutPart> = ReturnType<typeof layoutOf<P>>;
