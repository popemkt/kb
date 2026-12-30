/**
 * A row's plan belongs to its tags. The kernel supplies the parts and the
 * views. Each row still owns its values, focus and expansion, and chooses
 * its own display options from the plan.
 */
import { Fragment, useMemo, useSyncExternalStore, type ReactNode } from "react";
import { checkRuleOf, templateFieldsOf, typeRefsOf } from "@kb/model";
import { OUTLINE_POINT_DEFINITIONS } from "@kb/outline";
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
import { layoutOf, type RowLayout, type Place, type When } from "./row-layout";
import { RowPlace, type DrawnPart } from "./row-place";
import { drawContribution } from "./row-drawing";
import { rowCheckOf, type RowCheckState } from "./row-check-state";
import { rowOpening } from "./row-opening";

interface Row {
  readonly node: OutlineNode;
  readonly shown: OutlineNode;
  readonly locked: boolean;
  readonly instanceKey: string;
  readonly depth: number;
  readonly check: RowCheckState | null;
  readonly chrome: Pick<ReturnType<typeof resolveRowChrome>, "hasFields" | "showsViewControl">;
  readonly described: boolean;
  readonly editing: string | null;
  readonly title?: { quiet: boolean };
  readonly view: FrameViewKey | null;
  readonly toolbar: ToolbarShown;
}

/** Pieces the fixed bullet and text already know how to draw. */
interface Pieces {
  readonly count?: number;
  readonly padlock?: ReactNode;
  readonly pills?: ReactNode;
  readonly trash?: { restore: ReactNode; delete: ReactNode } | null;
}

export interface RowPart {
  readonly label: string;
  readonly address?: string;
  readonly required?: boolean;
  readonly when?: When;
  readonly startsOut?: (family: OutlineNode | undefined) => boolean;
  readonly fixed?: boolean;
  readonly titlePlace?: Place;
  readonly atRest?: (row: Row) => boolean;
  /** The first place is where the part starts. */
  readonly places: readonly [Place, ...Place[]];
  /** Return null when the part has nothing to show on this row. */
  readonly draw: (
    row: Row,
    pieces: Pieces,
    place: Place,
    mark: Readonly<Record<string, string>>,
  ) => ReactNode;
}

export const RowPartPoint = PointName<RowPart>()(OUTLINE_POINT_DEFINITIONS.rowPart.name);

function arrange({ placements, limits }: RowLayout) {
  const marked = placements.map((part) => ({
    ...part,
    mark: {
      ...pointMark(RowPartPoint),
      ...contributionMark([RowPartPoint, part.id]),
      "data-row-place": part.place,
    },
  }));
  const places = Map.groupBy(marked, ({ place }) => place);
  // A page title has no gutters. A value omitted from the list is still
  // available on its own page, in the place its provider chose.
  const title = Map.groupBy(marked, ({ place, value, rule }) => {
    if (place === "gutter" || place === "rightGutter" || place === "out") {
      if (value.startsOut && rule === undefined) return "out";
      return (
        value.titlePlace ?? value.places.find((p) => p !== "gutter" && p !== "rightGutter") ?? "out"
      );
    }
    return rule?.place === undefined ? (value.titlePlace ?? place) : place;
  });
  return (place: Place, row: Row, pieces: Pieces = {}) => {
    // An explicit edit opens the part in its primary place for this instance,
    // even when the saved layout omits it or leaves it behind More.
    const assigned = (row.title ? title : places).get(place);
    const editing =
      row.editing === null ? undefined : marked.find((part) => part.id === row.editing);
    const here = editing
      ? [
          ...(editing.value.places[0] === place ? [editing] : []),
          ...(assigned ?? []).filter((entry) => entry !== editing),
        ]
      : assigned;
    if (!here) return null;
    const drawn: DrawnPart[] = [];
    const limited = limits.get(place)?.two === true;
    for (const entry of here) {
      const mark =
        row.title || entry.id === row.editing
          ? { ...entry.mark, "data-row-place": place }
          : entry.mark;
      const part = drawContribution(entry, row, pieces, place, mark);
      if (part) drawn.push(part);
    }
    if (drawn.length === 0) return null;
    if (limited || place === "end" || drawn.some((part) => part.quiet || part.required)) {
      return (
        <RowPlace
          end={place === "end"}
          parts={drawn}
          limited={limited}
          header={row.title !== undefined}
        />
      );
    }
    if (drawn.length === 1) return drawn[0]?.content;
    return drawn.map(({ id, content }) => <Fragment key={id}>{content}</Fragment>);
  };
}

const readParts = pointReader(RowPartPoint);
const readViews = pointReader(ViewPoint);

function planFor(
  parts: readonly Contribution<RowPart>[],
  node: OutlineNode | undefined,
  schema: SchemaIndex,
) {
  const dependencies = new Map<string, OutlineNode | undefined>();
  const lookup = (id: string) => {
    const definition = schema.get(id);
    dependencies.set(id, definition);
    return definition;
  };
  const catalog = browserHost().viewCatalog();
  const views = readViews();
  const opening = tagOpeningOf(node, catalog, views, lookup);
  return {
    dependencies,
    check: node ? checkRuleOf(node, lookup) : null,
    draw: arrange(layoutOf(parts, lookup)),
    rowView: tagRowViewOf(node, catalog, views, lookup),
    opening,
    template: opening === null ? [] : templateFieldsOf([opening.tag], lookup),
  };
}

type Plan = ReturnType<typeof planFor>;

// A point reader gives every row the same array until the kernel changes.
const plans = new WeakMap<readonly Contribution<RowPart>[], Map<string, Plan>>();

function current(plan: Plan, schema: SchemaIndex) {
  // Read through this row's own graph reader even on a hit. Each row must
  // hear a change to a tag it inherited or a setting the opening read.
  for (const [id, definition] of plan.dependencies) {
    if (schema.get(id) !== definition) return false;
  }
  return true;
}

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
    let plan = cache.get(key);
    if (!plan || !current(plan, schema)) {
      plan = planFor(parts, node, schema);
      cache.set(key, plan);
    }
    return {
      draw: plan.draw,
      check: node ? rowCheckOf(node, schema, plan.check) : null,
      rowView: plan.rowView,
      opening: rowOpening(node, plan.opening, plan.template),
    };
  }, [node, schema, parts]);
}
