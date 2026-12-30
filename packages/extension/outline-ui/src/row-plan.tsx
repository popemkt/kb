/**
 * A row's plan belongs to its tags. The kernel supplies the parts and the
 * views. Each row still owns its values, focus and expansion, and chooses
 * its own display options from the plan.
 */
import { Fragment, useMemo, useSyncExternalStore, type ReactNode } from "react";
import { checkRuleOf, kindsOf, templateFieldsOf, typeRefsOf } from "@kb/model";
import { outlineExtension, OUTLINE_POINT_DEFINITIONS } from "@kb/outline";
import { PointName, type Contribution } from "@kb/plugin";
import type { FrameViewKey } from "@kb/views";
import {
  browserHost,
  contributionMark,
  pointMark,
  pointReader,
  subscribeUiKernel,
  tagOpeningOf,
  tagRowViewOf,
  ViewPoint,
  type OutlineNode,
  type SchemaIndex,
  type resolveRowChrome,
} from "@kb/ui-sdk";
import type { ToolbarShown } from "./view-toolbar-shown";
import {
  fieldPlace,
  isDestination,
  layoutOf,
  planIn,
  type Resolved,
  type RowLayout,
  type Place,
  type LayoutPart,
  type Lookup,
} from "./row-layout";
import { RowPlace, type DrawnPart } from "./row-place";
import { RowDrawing, type OfferedPart } from "./row-drawing";
import { rowCheckOf, type RowCheckState } from "./row-check-state";
import { rowOpening } from "./row-opening";

interface Row {
  readonly node: OutlineNode;
  readonly shown: OutlineNode;
  readonly locked: boolean;
  readonly instanceKey: string;
  readonly depth: number;
  readonly check: RowCheckState | null;
  readonly chrome: Pick<
    ReturnType<typeof resolveRowChrome>,
    "hasFields" | "showsViewControl" | "showsChildContainer"
  >;
  readonly title?: { described: boolean; quiet: boolean };
  readonly view: FrameViewKey | null;
  readonly toolbar: ToolbarShown;
}

/** Pieces the fixed bullet and text already know how to draw. */
interface Pieces {
  readonly count?: ReactNode;
  readonly padlock?: ReactNode;
  readonly pills?: ReactNode;
  readonly trash?: { restore: ReactNode; delete: ReactNode } | null;
}

export interface RowPart extends LayoutPart {
  readonly members?: (
    entry: Contribution<RowPart>,
    fields: readonly string[],
    lookup: Lookup,
  ) => readonly Contribution<RowPart>[];
  readonly address?: string;
  readonly atRest?: (row: Row) => boolean;
  /** Return null when the part has nothing to show on this row. */
  readonly draw: (
    row: Row,
    pieces: Pieces,
    place: Place,
    mark: Readonly<Record<string, string>>,
  ) => ReactNode;
}

export const RowPartPoint = PointName<OfferedPart>()(OUTLINE_POINT_DEFINITIONS.rowPart.name);

/** Only the outline supplies fixed pieces, required parts and field groups.
 * Never let a bad place or a callback from a contribution into the plan. */
function installedPart(part: OfferedPart | null | undefined): RowPart | undefined {
  if (
    !part ||
    typeof part.label !== "string" ||
    !Array.isArray(part.places) ||
    !part.places.length ||
    !part.places.every((name: string) => isDestination(name) && name !== "out")
  )
    return undefined;
  return {
    label: part.label,
    places: part.places,
    when: part.when === "point" ? "point" : "always",
    draw: (row, _, place, mark) => <RowDrawing part={part} args={[row, {}, place, mark]} />,
  };
}

export function rowLayout(
  parts: readonly Contribution<OfferedPart>[],
  lookup: Lookup,
  tags: readonly string[],
  fields: readonly string[] = templateFieldsOf(tags, lookup),
) {
  const entries = parts.flatMap((entry) => {
    const { value } = entry;
    const part =
      entry.owner === outlineExtension.name && "draw" in value ? value : installedPart(value);
    if (!part) return [];
    const accepted = { ...entry, value: part };
    return [accepted, ...(part.members?.(accepted, fields, lookup) ?? [])];
  });
  return layoutOf(entries, lookup, tags);
}

function arrange({ placements, limits, separate }: RowLayout<RowPart>) {
  const marked = placements
    .filter(({ value }) => value.fieldId === undefined || separate.has(value.fieldId))
    .map((part) => ({
      ...part,
      mark: {
        ...pointMark(RowPartPoint),
        ...contributionMark([RowPartPoint, part.id]),
        "data-row-place": part.place,
      },
    }));
  const places = Map.groupBy(marked, ({ place }) => place);
  const title = Map.groupBy(marked, (placement) => placement.title);
  return (place: Place, row: Row, pieces: Pieces = {}) => {
    const here = (row.title ? title : places).get(place);
    if (!here) return null;
    const drawn: DrawnPart[] = [];
    const limited = limits.get(place)?.two === true;
    for (const { id, value, when, mark: at } of here) {
      const mark = row.title ? { ...at, "data-row-place": place } : at;
      const content = value.draw(row, pieces, place, mark);
      if (content === null || content === undefined) continue;
      drawn.push({
        id,
        mark,
        content,
        label: value.label,
        required: value.required === true,
        quiet: when === "point" && value.atRest?.(row) !== true && row.title?.quiet !== false,
      });
    }
    if (drawn.length === 0) return null;
    if (limited || place === "end" || drawn.some((part) => part.quiet || part.required)) {
      return (
        <RowPlace place={place} parts={drawn} limited={limited} header={row.title !== undefined} />
      );
    }
    if (drawn.length === 1) return drawn[0]?.content;
    return drawn.map(({ id, content }) => <Fragment key={id}>{content}</Fragment>);
  };
}

const readParts = pointReader(RowPartPoint);
const readViews = pointReader(ViewPoint);

function planFor(
  parts: readonly Contribution<OfferedPart>[],
  node: OutlineNode | undefined,
  lookup: Lookup,
) {
  const catalog = browserHost().viewCatalog();
  const views = readViews();
  const opening = tagOpeningOf(node, catalog, views, lookup);
  const tags = kindsOf(node, lookup);
  const fields = templateFieldsOf(tags, lookup);
  const members = new Set(fields);
  function drawing(ids: readonly string[], read: Lookup) {
    const layout = rowLayout(parts, read, tags, ids);
    return { draw: arrange(layout), separate: layout.separate, showByField: layout.showByField };
  }
  const base = drawing(fields, lookup);
  // A field added by hand has no template. Keep just the combinations
  // with an explicit choice alongside the common plan for these tags.
  const variants = new Map<string, Resolved<typeof base>>();
  function drawingFor(row: OutlineNode | undefined, schema: SchemaIndex) {
    if (!row) return base;
    const extra = Object.keys(row.props).filter(
      (id) => !members.has(id) && fieldPlace(schema.get(id)) !== undefined,
    );
    if (!extra.length) return base;
    return planIn(variants, JSON.stringify(extra), schema, (read) =>
      drawing([...fields, ...extra], read),
    );
  }
  return {
    check: node ? checkRuleOf(node, lookup) : null,
    drawingFor,
    rowView: tagRowViewOf(node, catalog, views, lookup),
    opening,
    template: opening === null ? [] : templateFieldsOf([opening.tag], lookup),
  };
}

type Plan = ReturnType<typeof planFor>;

// A point reader gives every row the same array until the kernel changes.
const plans = new WeakMap<readonly Contribution<OfferedPart>[], Map<string, Resolved<Plan>>>();

export function useRowPlan(node: OutlineNode | undefined, schema: SchemaIndex) {
  const parts = useSyncExternalStore(subscribeUiKernel, readParts, readParts);
  return useMemo(() => {
    let cache = plans.get(parts);
    if (!cache) {
      cache = new Map();
      plans.set(parts, cache);
    }
    // The first tag that provides a view wins, so the order is significant.
    const key = JSON.stringify(typeRefsOf(node));
    const plan = planIn(cache, key, schema, (lookup) => planFor(parts, node, lookup));
    return {
      ...plan.drawingFor(node, schema),
      check: node ? rowCheckOf(node, schema, plan.check) : null,
      rowView: plan.rowView,
      opening: rowOpening(node, plan.opening, plan.template),
    };
  }, [node, schema, parts]);
}
