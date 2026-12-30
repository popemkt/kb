/**
 * A row's plan belongs to its tags. The kernel supplies the parts and the
 * views. Each row still owns its values, focus and expansion, and chooses
 * its own display options from the plan.
 */
import { Fragment, useMemo, useSyncExternalStore, type ReactNode } from "react";
import { checkRuleOf, templateFieldsOf, typeRefsOf } from "@kb/model";
import { outlineExtension, OUTLINE_POINT_DEFINITIONS } from "@kb/outline";
import { PointName, type Contribution } from "@kb/plugin";
import type { FrameViewKey } from "@kb/views";
import {
  browserHost,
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
import { RowPlace, type DrawnPart } from "./row-place";
import { RowDrawing } from "./row-drawing";
import { rowCheckOf, type RowCheckState } from "./row-check-state";
import { rowOpening } from "./row-opening";

/** The bullet and words stay fixed. The other parts can name any of these places. */
type Place = "gutter" | "before" | "after" | "right" | "end" | "rightGutter" | "under" | "below";

interface Row {
  readonly node: OutlineNode;
  readonly shown: OutlineNode;
  readonly instanceKey: string;
  readonly depth: number;
  readonly check: RowCheckState | null;
  readonly chrome: ReturnType<typeof resolveRowChrome>;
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

export interface RowPart {
  readonly label: string;
  readonly required?: boolean;
  readonly when?: "point";
  readonly atRest?: (row: Row) => boolean;
  /** The first place is where the part starts. */
  readonly places: readonly [Place, ...Place[]];
  /** Return null when the part has nothing to show on this row. */
  readonly draw: (row: Row, pieces: Pieces) => ReactNode;
}

export const RowPartPoint = PointName<RowPart>()(OUTLINE_POINT_DEFINITIONS.rowPart.name);

function arrange(parts: readonly Contribution<RowPart>[]) {
  const places = Map.groupBy(parts, ({ value }) => value.places[0]);
  return (place: Place, row: Row, pieces: Pieces = {}) => {
    const here = places.get(place);
    if (!here) return null;
    const drawn: DrawnPart[] = [];
    for (const { id, owner, value } of here) {
      const content =
        owner === outlineExtension.name ? (
          value.draw(row, pieces)
        ) : (
          <RowDrawing part={value} args={[row, pieces]} />
        );
      if (content === null || content === undefined) continue;
      drawn.push({
        id,
        content,
        label: value.label,
        required: value.required === true,
        quiet: value.when === "point" && value.atRest?.(row) !== true,
      });
    }
    if (drawn.length === 0) return null;
    if (place === "end" || drawn.some((part) => part.quiet)) {
      return <RowPlace parts={drawn} limited={place === "end"} />;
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
    draw: arrange(parts),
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
