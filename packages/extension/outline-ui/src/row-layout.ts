import {
  compareRootOrder,
  rankBetween,
  repairGroup,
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
import type { OutlineNode, SchemaIndex, TagBadge } from "@kb/ui-sdk";
import type { ComponentType, ReactNode } from "react";

export const familyId = extensionNodeId("outline");
export const layoutFields = OUTLINE_IDS.layout;
export type Destination = keyof typeof layoutFields.places;
export type Place = Exclude<Destination, "out">;
export type When = keyof typeof layoutFields.times;
/** These places take vertical space, so their parts cannot wait for a pointer. */
export function onOwnLine(place: Destination) {
  return place === "under" || place === "below";
}

export function quietAt(when: When, place: Destination) {
  return when === "point" && !onOwnLine(place);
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

/** What the example row stands for. */
export interface Example {
  readonly name: string;
  readonly tags: readonly TagBadge[];
  /** The fields that still travel together, by name. */
  readonly fields: readonly string[];
}

export interface LayoutPart {
  readonly kind?: "info" | "button" | "field";
  readonly label: string;
  /** What its button shows, to know it by in a list. */
  readonly icon?: ComponentType<{ readonly size?: number }>;
  /** What it looks like on the example row. Its icon or its name, when it has none. */
  readonly sample?: (example: Example) => ReactNode;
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
  readonly grouped: boolean;
  readonly quiet: boolean;
  readonly required: boolean;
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
  readonly ranks: ReadonlyMap<string, string>;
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

function previewChange(layer: ReturnType<typeof rulesOf> | undefined, change: PlacementChange) {
  if (!layer) return;
  for (const [id, rank] of change.ranks) {
    const previous = layer.parts.get(id);
    layer.parts.set(id, {
      id: previous?.id ?? "",
      when: previous?.when,
      show: previous?.show,
      place: change.place,
      rank,
    });
  }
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
  changes: readonly PlacementChange[] = [],
) {
  const family = lookup(source);
  const defaults = rulesOf(family, lookup);
  const layers = [...tags.map((tag) => rulesOf(lookup(tag), lookup)), defaults];
  const owners = [...tags, source];
  for (const change of changes) previewChange(layers[owners.indexOf(change.target)], change);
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
    let grouped = false;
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
      else grouped = true;
    }
    const title = titlePlace(value, place, requested !== undefined);
    const resolved = {
      ...entry,
      rule: rules[0],
      place,
      rank,
      order: rank ?? order,
      grouped,
      required: value.required === true,
      quiet: quietAt(when, place),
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
    slots,
    separate,
    showByField,
    target: tags[0] ?? source,
  };
}

/** The caller supplies the parts present and quiet on this particular row. */
export function slotOrder<
  T extends { required: boolean; quiet: boolean; rank?: string | undefined },
>(parts: readonly T[], limited: boolean) {
  if (!limited) return parts;
  const ranked = parts.some((part) => part.rank !== undefined);
  return parts.toSorted(
    (a, b) =>
      Number(b.required) - Number(a.required) || (ranked ? 0 : Number(a.quiet) - Number(b.quiet)),
  );
}

function limitedAt(layout: RowLayout, place: Destination) {
  return place !== "out" && layout.slots.get(place)?.two === true;
}

export function shownIn(layout: RowLayout, place: Destination) {
  return slotOrder(
    layout.placements.filter(
      (part) => !part.grouped && part.value.fixed !== true && part.place === place,
    ),
    limitedAt(layout, place),
  );
}

/** Every legal gap, with its neighbours and the gap the part already occupies. */
export function positions(layout: RowLayout, part: Placement, place: Destination) {
  const parts = shownIn(layout, place);
  const original = parts.findIndex((p) => p.id === part.id);
  const others = parts.filter((p) => p.id !== part.id);
  const limited = limitedAt(layout, place);
  const first = limited ? others.filter((p) => p.required).length : 0;
  const gaps = [...others.slice(first), undefined];
  if (limited && part.required) gaps.splice(1);
  return gaps.map((before, i) => ({
    before,
    previous: others[first + i - 1],
    current: original === first + i,
  }));
}

/** Give preview and save the same ranks, including any repair at a tied gap. */
export function moveTo(
  layout: RowLayout,
  part: Placement,
  place: Destination,
  before?: string | null,
): PlacementChange | undefined {
  // With Fields it has no place of its own, not even in the place Fields has.
  const there = part.place === place && !part.grouped;
  if (!fits(part.value, place) || (there && before === undefined)) return undefined;
  const gaps = positions(layout, part, place);
  const at =
    gaps.length === 1 ? 0 : gaps.findIndex((gap) => gap.before?.id === (before ?? undefined));
  if (gaps[at]?.current !== false) return undefined;
  const others = gaps.flatMap((gap) => gap.before ?? []);
  const ranks = repairGroup(
    [...others.slice(0, at), { id: part.id }, ...others.slice(at)],
    () => [],
  );
  return { target: layout.target, id: part.id, place, ranks };
}

/** What can be arranged now: the example's layout, and the layout of each owner it stands for. */
export interface Hand {
  readonly layout: RowLayout;
  readonly owners: readonly RowLayout[];
}

/** The same move for each owner that is being arranged. Each keeps its own
 * order, so a neighbour one of them has elsewhere means the end of the place. */
export function moveIn(
  { layout: example, owners }: Hand,
  drawn: Placement,
  place: Destination,
  before?: string | null,
) {
  const partIn = (layout: RowLayout) => layout.placements.find((p) => p.id === drawn.id);
  // Put back where it was drawn, nothing changes, also for an owner that has
  // it elsewhere. The list off the row has no order.
  const still = place === "out" ? drawn.place === "out" : !moveTo(example, drawn, place, before);
  if (still) return undefined;
  const changes = owners.flatMap((layout) => {
    const part = partIn(layout);
    if (!part) return [];
    const there = shownIn(layout, place).some((p) => p.id === before);
    return moveTo(layout, part, place, there || before === undefined ? before : null) ?? [];
  });
  return changes.length > 0 ? changes : undefined;
}

/** When the layout these owners set themselves last changed. Undefined when they set nothing. */
export function lastChange(targets: readonly string[], lookup: Lookup) {
  return targets
    .flatMap((target) => refValuesOf(lookup(target), layoutFields.rows))
    .flatMap((id) => lookup(id)?.updatedAt ?? [])
    .toSorted()
    .at(-1);
}

/** Whether owners arranged together disagree about a part they have or a place's limit. */
export function differ(owners: readonly RowLayout[]) {
  const seen = new Map<string, string>();
  const other = (key: string, now: string) => {
    const before = seen.get(key);
    seen.set(key, now);
    return before !== undefined && before !== now;
  };
  return owners.some(
    (layout) =>
      layout.placements.some(({ id, place, grouped, when, show }) =>
        other("part " + id, [place, grouped, when, show].join()),
      ) || destinations.some((place) => other("place " + place, String(limitedAt(layout, place)))),
  );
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

/** The next place along the row that takes the part, for the arrow keys. */
export function placeBeside(part: Placement, step: 1 | -1) {
  const takes = destinations.filter((place) => place !== "out" && fits(part.value, place));
  const at = takes.indexOf(part.place);
  return at < 0 ? takes[0] : takes[at + step];
}
