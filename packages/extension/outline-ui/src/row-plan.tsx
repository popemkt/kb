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
  uiKernelReader,
  nodeAction,
  nodeMenu,
  toast,
  rowTextReadOnlyReason,
  shownNode,
  type CommandContext,
  type NodeCommand,
  contributionMark,
  pointMark,
  pointReader,
  resolveVisibleProps,
  useDebugFields,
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
  type Placement,
  type PlacementChange,
  layoutOf,
  quietAt,
  planIn,
  type Resolved,
  type RowLayout,
  type Place,
  type LayoutPart,
  type Lookup,
} from "./row-layout";
import { RowPlace, type DrawnPart, CountingPlace } from "./row-place";
import { installedPart, type ButtonFor, type OfferedPart } from "./installed-part";
import { OnScreen, RowDrawing } from "./row-drawing";
import { rowCheckOf, type RowCheckState } from "./row-check-state";
import { Arranged } from "./layout-arranged";
import { usePreview } from "./layout-preview";
import { rowOpening } from "./row-opening";

/** A field has one destination. Keep unsplit fields together in their
 * original order and give each exception just its own values. */
type Fields = ReturnType<typeof resolveVisibleProps>;
const empty = new Map<string | undefined, Fields>();
export function fieldGroups(fields: Fields, separate: ReadonlySet<string>) {
  return fields.length === 0
    ? empty
    : Map.groupBy(fields, ({ fieldId }) => (separate.has(fieldId) ? fieldId : undefined));
}

/** Titles and freestanding sections have no bullet to resolve their fields. */
export function usePageFields(node: OutlineNode | undefined, schema: SchemaIndex) {
  const plan = useRowPlan(node, schema);
  const showDebugFields = useDebugFields(node?.id ?? "");
  const visible = node
    ? resolveVisibleProps(node, schema, {
        showDebugFields,
        revealed: plan.opening?.revealed,
        showByField: plan.showByField,
      })
    : [];
  return { ...plan, fields: fieldGroups(visible, plan.separate) };
}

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
  readonly fields: ReturnType<typeof fieldGroups>;
  readonly described: boolean;
  readonly editing: string | null;
  readonly arranging?: boolean;
  readonly title?: { quiet: boolean };
  readonly view: FrameViewKey | null;
  readonly toolbar: ToolbarShown;
}

/** Pieces the fixed bullet and text already know how to draw. */
interface Pieces {
  readonly count?: number;
  readonly notice?: ReactNode;
  readonly pills?: ReactNode;
  readonly trash?: { restore: ReactNode; delete: ReactNode } | null;
}

export interface RowPart extends LayoutPart {
  readonly members?: (
    entry: Contribution<RowPart>,
    fields: readonly string[],
    lookup: Lookup,
  ) => readonly Contribution<RowPart>[];
  /** Retain an existing layout preference when a bundled part moves between families. */
  readonly savedId?: string;
  readonly installed?: boolean;
  readonly address?: string;
  readonly button?: ButtonFor;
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

export function rowLayout(
  parts: readonly Contribution<RowPart | OfferedPart>[],
  lookup: Lookup,
  tags: readonly string[],
  fields: readonly string[] = templateFieldsOf(tags, lookup),
  changes?: readonly PlacementChange[],
) {
  const entries = parts.flatMap((entry) => {
    const { value } = entry;
    const part =
      "draw" in value
        ? uiKernelReader.provenance(entry.owner)?.source === "bundled"
          ? value
          : undefined
        : installedPart(value);
    if (!part) return [];
    const accepted = {
      ...entry,
      id: part.savedId ?? entry.id,
      value: "draw" in value ? part : { ...part, installed: true },
    };
    return [accepted, ...(part.members?.(accepted, fields, lookup) ?? [])];
  });
  return layoutOf(entries, lookup, tags, undefined, changes);
}

/** Decide whether there is anything to place before reserving a column.
 * Drawing or deciding visibility can fail here, and its children can fail later in React. */
function drawContribution(
  { id, value: part, when, rank, required }: Placement<RowPart>,
  ...args: Parameters<RowPart["draw"]>
) {
  const [row, , place, mark] = args;
  try {
    const content = part.draw(...args);
    const installed = part.installed === true;
    if (content === null || content === undefined || typeof content === "boolean") return null;
    return {
      id,
      mark,
      component: installed && typeof content !== "string",
      label: part.label,
      rank,
      required: required || row.editing === id,
      quiet:
        row.editing !== id &&
        quietAt(when, place) &&
        part.atRest?.(row) !== true &&
        row.title?.quiet !== false,
      content: installed ? <RowDrawing args={args}>{content}</RowDrawing> : content,
    };
  } catch {
    return null;
  }
}

function arrange({ placements, slots }: RowLayout<RowPart>) {
  const marked = placements
    .filter((part) => !part.grouped)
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
    const limited = slots.get(place)?.two === true;
    for (const entry of here) {
      const mark =
        row.title || entry.id === row.editing
          ? { ...entry.mark, "data-row-place": place }
          : entry.mark;
      const part = drawContribution(entry, row, pieces, place, mark);
      if (!part) continue;
      if (part.component && !limited) part.content = <OnScreen>{part.content}</OnScreen>;
      drawn.push(
        row.arranging === true
          ? { ...part, content: <Arranged part={part} place={place} /> }
          : part,
      );
    }
    return contents(drawn, { place, limited, header: row.title !== undefined });
  };
}

function contents(
  drawn: DrawnPart[],
  options: { place: Place; limited: boolean; header: boolean },
) {
  const { limited, place } = options;
  if (drawn.length === 0) return null;
  if (limited && drawn.some((part) => part.component === true)) {
    return <CountingPlace {...options} parts={drawn} />;
  }
  if (limited || place === "end" || drawn.some((part) => part.quiet || part.required)) {
    return <RowPlace {...options} parts={drawn} />;
  }
  if (drawn.length === 1) return drawn[0]?.content;
  return drawn.map(({ id, content }) => <Fragment key={id}>{content}</Fragment>);
}

const readParts = pointReader(RowPartPoint);
const readViews = pointReader(ViewPoint);

function planFor(
  parts: readonly Contribution<OfferedPart>[],
  node: OutlineNode | undefined,
  lookup: Lookup,
  changes?: readonly PlacementChange[],
) {
  const catalog = browserHost().viewCatalog();
  const views = readViews();
  const opening = tagOpeningOf(node, catalog, views, lookup);
  const tags = kindsOf(node, lookup);
  const fields = templateFieldsOf(tags, lookup);
  const members = new Set(fields);
  function drawing(ids: readonly string[], read: Lookup) {
    const layout = rowLayout(parts, read, tags, ids, changes);
    const omitted = layout.placements.filter(
      ({ place, value }) => place === "out" && value.button !== undefined,
    );
    return {
      draw: arrange(layout),
      omitted,
      separate: layout.separate,
      showByField: layout.showByField,
    };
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
const plans = new WeakMap<
  readonly Contribution<OfferedPart>[] | readonly PlacementChange[],
  Map<string, Resolved<Plan>>
>();

function planOf(
  parts: readonly Contribution<OfferedPart>[],
  node: OutlineNode | undefined,
  schema: SchemaIndex,
  changes?: readonly PlacementChange[],
) {
  const identity = changes ?? parts;
  let cache = plans.get(identity);
  if (!cache) {
    cache = new Map();
    plans.set(identity, cache);
  }
  // The first tag that provides a view wins, so the order is significant.
  const key = JSON.stringify(typeRefsOf(node));
  return planIn(cache, key, schema, (lookup) => planFor(parts, node, lookup, changes));
}

/** The fields the row of `node` draws, as `usePageFields` has them, for a command. */
export function drawnFields(node: OutlineNode, schema: SchemaIndex): Fields {
  const plan = planOf(readParts(), node, schema);
  return resolveVisibleProps(node, schema, {
    showDebugFields: browserHost().debugFields.ids().has(node.id),
    revealed: rowOpening(node, plan.opening, plan.template)?.revealed,
    showByField: plan.drawingFor(node, schema).showByField,
  });
}

/** The same button and target the row would offer in its starting place.
 * Command resolution runs again at invocation, including the lock check. */
export function omittedButtons({
  target,
  outline,
}: CommandContext): readonly Contribution<NodeCommand>[] {
  const node = target.nodeId === null ? undefined : outline.nodes.get(target.nodeId);
  const parts = readParts();
  if (!node || !parts.some(({ owner }) => owner !== outlineExtension.name)) return [];
  const host = browserHost();
  const schema = host.schema();
  const row = shownNode(node, schema);
  const { omitted } = planOf(parts, row, schema).drawingFor(row, schema);
  if (!omitted.length) return [];
  const locked =
    rowTextReadOnlyReason(
      node.id,
      node,
      schema,
      (id) => host.graph.state().index?.isVirtual(id) ?? false,
    ) !== null;
  return omitted.flatMap(({ id, owner, value }) => {
    const button = value.button?.({ row, locked, place: value.places[0] });
    if (!button) return [];
    const Icon = button.icon;
    const command: NodeCommand = {
      id: `outline.row-part.${id}`,
      menu: nodeMenu("view", 31),
      chrome: () => ({ label: button.label, icon: <Icon size={14} /> }),
      run: (ctx) =>
        nodeAction(ctx, async () => {
          try {
            await button.run();
          } catch {
            toast(`Could not run ${button.label}`, "error");
          }
        }),
    };
    return [{ owner, id, aliases: [], value: command }];
  });
}

export function useRowPlan(node: OutlineNode | undefined, schema: SchemaIndex) {
  const parts = useSyncExternalStore(subscribeUiKernel, readParts, readParts);
  const base = useMemo(() => planOf(parts, node, schema), [node, schema, parts]);
  const changes = usePreview(node?.id ?? "");
  return useMemo(() => {
    const plan = changes ? planOf(parts, node, schema, changes) : base;
    return {
      ...plan.drawingFor(node, schema),
      check: node ? rowCheckOf(node, schema, plan.check) : null,
      rowView: plan.rowView,
      opening: rowOpening(node, plan.opening, plan.template),
    };
  }, [node, schema, parts, changes, base]);
}
