import { memo, useCallback, useEffect, useMemo, useState, type ComponentType } from "react";
import {
  fieldsSectionProps,
  browserHost,
  Bullet,
  ChoiceMenu,
  copyText,
  bulletClickIntent,
  cn,
  EDGE_FADE_CLASS,
  type FieldContext,
  type FieldEditorProps,
  type FieldValuesOf,
  fieldValuesOf,
  frameRows,
  type FrameSubject,
  type GraphRead,
  isReadOffGraph,
  type NodeMap,
  NodeRow,
  Reveal,
  nodeTarget,
  OutlineLine,
  type OutlineNode,
  pressKeepsKeyboard,
  type SchemaIndex,
  RefName,
  refStateIn,
  resolveRowChrome,
  resolveTableColumns,
  shownNode,
  shownNodeId,
  type TableColumnSpec,
  useDebugFields,
  useFieldEditor,
  useFollow,
  useFrameView,
  useGraphRead,
  useIsActive,
  useIsOpen,
  useIsSelected,
} from "@kb/ui-sdk";
import { FrameAddRow } from "./add-row";
import { useViewBreakout } from "./breakout";
import { fieldTypeOf, type RefState, SYSTEM_IDS } from "@kb/model";
import {
  CALCULATION_LABELS,
  calculate,
  calculationSetting,
  type Calculation,
  type ParamsOf,
  type SortSpec,
} from "@kb/views";
import { CollectionTableView } from "@kb/collections";

/** The Name column is the node-text field, so sorting by it names a node like any other column. */
const NAME_COLUMN = SYSTEM_IDS.nodeTextField;

interface TableViewProps {
  /** The frame the table lays out, and what its host draws each row with. */
  frame: FrameSubject;
  /** The settings the table reads, decoded from the frame (`frameViewOf`). */
  settings: ParamsOf<typeof CollectionTableView>;
  nodes?: NodeMap;
  /** What field values resolve against (`fieldContextOf`); the page's graph by default. */
  context?: FieldContext;
  /** Test/override hook — defaults to prefs store width. */
  widthPref?: "centered" | "full";
}

export function TableView({
  frame,
  settings,
  nodes: nodesProp,
  context: contextProp,
  widthPref: widthPrefProp,
}: TableViewProps) {
  const { frameId, rowKey, rowIds, pages, made, revealMorePages, RowText, bulletPress } = frame;
  const Field = useFieldEditor();
  const graph = useGraphRead();
  const nodes = nodesProp ?? graph.outline;
  const frameNode = nodes.get(frameId);
  // Columns are a property of the FRAME, not of any row: one header serves
  // every row, so the frame node is the only thing "per-node" can mean here.
  const debugColumns = useDebugFields(frameId);

  // Column names and every field shown are schema, read from the whole graph
  // (`lib/schema.ts`), whatever projection the rows come from.
  const context = contextProp ?? graph;
  const schema = context.schema;

  // Row order and pagination come from the shared owner, so the rows rendered
  // here are exactly the rows keyboard navigation can reach.
  const rows = useMemo(
    () =>
      frameRows({
        frameId,
        nodes,
        schema,
        view: { key: CollectionTableView, params: settings },
        rowIds,
        pages,
        made,
      }),
    [frameId, nodes, schema, settings, rowIds, pages, made],
  );
  const columns = useMemo(
    () => resolveTableColumns(settings, rows.ordered, schema, debugColumns),
    [settings, rows.ordered, schema, debugColumns],
  );

  const displayedChildren = rows.rendered;
  const hasMore = rows.hasMore;
  const valuesOf = useMemo(
    () =>
      fieldValuesOf(
        displayedChildren.map((row) => shownNode(row, schema)),
        columns,
        graph,
      ),
    [displayedChildren, columns, schema, graph],
  );

  const [localColwidth, setLocalColwidth] = useState<Record<string, number>>({});
  const [resizing, setResizing] = useState<string | null>(null);

  useEffect(() => {
    if (resizing === null) {
      setLocalColwidth(settings.colwidth);
    }
  }, [settings.colwidth, resizing]);

  const handleResizeStart = useCallback(
    (colId: string, initialWidth: number, e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setResizing(colId);

      const startX = e.clientX;

      const handleMouseMove = (me: MouseEvent) => {
        const delta = me.clientX - startX;
        const newWidth = Math.max(60, initialWidth + delta);
        setLocalColwidth((prev) => ({ ...prev, [colId]: newWidth }));
      };

      const handleMouseUp = (me: MouseEvent) => {
        window.removeEventListener("mousemove", handleMouseMove);
        window.removeEventListener("mouseup", handleMouseUp);
        const delta = me.clientX - startX;
        const finalWidth = Math.max(60, initialWidth + delta);
        setResizing(null);
        void browserHost().writes.setColumnWidth(frameId, colId, finalWidth);
      };

      window.addEventListener("mousemove", handleMouseMove);
      window.addEventListener("mouseup", handleMouseUp);
    },
    [frameId],
  );

  const handleHeaderSortClick = useCallback(
    (fieldId: string) => {
      void browserHost().writes.toggleViewSort(frameId, fieldId);
    },
    [frameId],
  );

  const {
    scroller,
    className: breakoutClass,
    data: breakoutData,
  } = useViewBreakout({
    frame,
    wants: true,
    widthPref: widthPrefProp,
    mounted: frameNode !== undefined || rowIds !== undefined,
  });

  if (!frameNode && !rowIds) return null;

  return (
    <div
      ref={scroller}
      className={cn(
        "table-view kb-text overflow-x-auto my-2 rounded-md border border-foreground/[0.06] bg-background",
        EDGE_FADE_CLASS,
        // w-full is a utility, so it would beat the breakout's width.
        breakoutClass ?? "w-full",
      )}
      data-table-view="true"
      data-frame-id={frameId}
      data-breakout={breakoutData}
    >
      <table className="w-full text-left border-collapse" style={{ minWidth: "max-content" }}>
        <thead>
          <tr className="border-b border-foreground/[0.06] bg-foreground/[0.02]">
            <ColumnHead
              fieldId={NAME_COLUMN}
              width={localColwidth[NAME_COLUMN] ?? settings.colwidth[NAME_COLUMN] ?? 220}
              sort={settings.sort}
              onSort={handleHeaderSortClick}
              onResize={handleResizeStart}
              label="Name"
              state="live"
            />
            {columns.map((col) => (
              <ColumnHead
                key={col.fieldId}
                fieldId={col.fieldId}
                width={localColwidth[col.fieldId] ?? settings.colwidth[col.fieldId] ?? 160}
                sort={settings.sort}
                onSort={isReadOffGraph(col.fieldId) ? null : handleHeaderSortClick}
                onResize={handleResizeStart}
                label={col.label}
                state={refStateIn(schema, col.fieldId)}
              />
            ))}
          </tr>
        </thead>
        <tbody>
          {displayedChildren.map((child) => {
            const childKey = rowKey(child.id);
            return (
              <TableRow
                key={childKey}
                child={child}
                childKey={childKey}
                columns={columns}
                context={context}
                valuesOf={valuesOf}
                RowText={RowText}
                bulletPress={bulletPress}
                Field={Field}
              />
            );
          })}
        </tbody>
        <tfoot>
          <tr className="border-t border-foreground/[0.06]" data-calc-row="true">
            <td />
            {columns.map((col) => (
              <CalcCell
                key={col.fieldId}
                frameId={frameId}
                column={col}
                settings={settings.calc}
                rows={rows.ordered}
                schema={schema}
                graph={graph}
              />
            ))}
          </tr>
        </tfoot>
      </table>

      {hasMore && (
        <div className="p-2 border-t border-foreground/[0.06] text-center">
          <button
            type="button"
            className="text-label text-faint-foreground hover:text-foreground font-medium px-3 py-1 rounded-xs bg-foreground/[0.04] hover:bg-foreground/[0.08] cursor-pointer"
            onClick={revealMorePages}
          >
            Show more ({rows.ordered.length - displayedChildren.length} remaining)
          </button>
        </div>
      )}
      <div className="p-1">
        <FrameAddRow frame={frame} filters={settings.filters} label="Add a row" />
      </div>
    </div>
  );
}

/**
 * A column's head: its name, which sorts by it where the rows can be ordered
 * by its field, and the handle that sets its width. The name starts where the words of the column's cells start, so a
 * head stands in the same columns they do: the Name column's cells are lines
 * of the outline, after a bullet; a field's are values, a text inset in.
 */
function ColumnHead({
  fieldId,
  label,
  state,
  width,
  sort,
  onSort,
  onResize,
}: {
  fieldId: string;
  label: string;
  /** Whether the field it heads is there: a frame may name one deleted since. */
  state: RefState;
  width: number;
  sort: readonly SortSpec[];
  /** Null for a field rows are not ordered by (`isReadOffGraph`). */
  onSort: ((fieldId: string) => void) | null;
  onResize: (fieldId: string, width: number, e: React.MouseEvent) => void;
}) {
  const head = (
    <div
      className={cn(
        "flex h-6 items-center gap-1",
        onSort !== null && "cursor-pointer hover:text-foreground",
      )}
      onClick={() => onSort?.(fieldId)}
    >
      <RefName className="truncate" name={label} state={state} />
      <SortIndicator sort={sort} fieldId={fieldId} />
    </div>
  );
  return (
    <th
      className="group/column relative py-0.5 text-label font-medium text-muted-foreground select-none"
      style={{ width: `${width}px` }}
    >
      {fieldId === NAME_COLUMN ? (
        <OutlineLine depth={0} className="px-1" text={head} />
      ) : (
        <div className="px-3">{head}</div>
      )}
      <ResizeHandle onMouseDown={(e) => onResize(fieldId, width, e)} />
    </th>
  );
}

const TableRow = memo(function TableRow({
  child,
  childKey,
  columns,
  context,
  valuesOf,
  RowText,
  bulletPress,
  Field,
}: {
  child: OutlineNode;
  childKey: string;
  columns: TableColumnSpec[];
  context: FieldContext;
  valuesOf: FieldValuesOf;
  RowText: FrameSubject["RowText"];
  bulletPress: FrameSubject["bulletPress"];
  Field: ComponentType<FieldEditorProps>;
}) {
  const isActive = useIsActive(child.id, childKey);
  const isSelected = useIsSelected(child.id, childKey);
  const open = useIsOpen(childKey);
  const follow = useFollow();
  // The cells are the shown node's (`lib/contextual-ref`); the row is `child`.
  const shown = shownNode(child, context.schema);
  const shownView = useFrameView(shown);
  const rowDebug = useDebugFields(shown.id);

  // A row's own field rows follow the row's own flag — the frame's debug
  // columns say nothing about whether this node reveals its sys.* props.
  const chrome = resolveRowChrome({
    node: child,
    schema: context.schema,
    view: shownView?.key ?? null,
    instanceKey: childKey,
    open,
    showDebugFields: rowDebug,
  });

  return (
    <tr
      className="group/node border-b border-foreground/[0.03] hover:bg-foreground/[0.02] transition-colors"
      data-node-id={child.id}
      data-instance-key={childKey}
      {...fieldsSectionProps(shown.id, childKey)}
    >
      {/* Its end is left to the next column, whose values hang their bullets into it. */}
      <td className="py-0.5 pr-3.5 pl-1 align-top">
        <NodeRow
          depth={0}
          nodeId={child.id}
          instanceKey={childKey}
          isSelected={isSelected}
          isActive={isActive}
          onRowClick={() => browserHost().selectNode(child.id, childKey)}
          bullet={
            <Bullet
              node={shown}
              collapsed={!open}
              collapsible={chrome.isExpandable}
              isRef={chrome.bulletIsRef}
              {...bulletPress(child.id, childKey)}
              onMouseDown={pressKeepsKeyboard}
              onClick={(e) => {
                const intent = bulletClickIntent(e, true);
                if (intent === "toggle") browserHost().toggleCollapse(childKey);
                else follow(nodeTarget(shownNodeId(child)), intent);
              }}
            />
          }
          content={
            <RowText node={child} instanceKey={childKey} isActive={isActive} tags={shown.tags} />
          }
        />
      </td>

      {columns.map((col) => (
        <td key={col.fieldId} className="px-2 py-1 align-top">
          <Field
            valueOnly
            instanceKey={childKey}
            nodeId={shown.id}
            fieldId={col.fieldId}
            label={col.label}
            values={valuesOf(shown, col.fieldId)}
            context={context}
          />
        </td>
      ))}
    </tr>
  );
});

/** A result as the row shows it, and as it is copied: at most two decimals. */
function shownResult(result: number): string {
  return String(Math.round(result * 100) / 100);
}

/**
 * A column's cell of the calculation row (DESIGN-UI.md → Calculations), over
 * every row the view's filter leaves. Its name opens the choices under it,
 * and the result copies.
 */
function CalcCell({
  frameId,
  column,
  settings,
  rows,
  schema,
  graph,
}: {
  frameId: string;
  column: TableColumnSpec;
  settings: Readonly<Record<string, Calculation>>;
  rows: readonly OutlineNode[];
  schema: SchemaIndex;
  graph: GraphRead;
}) {
  const calc = settings[column.fieldId];
  const type = fieldTypeOf(schema.get(column.fieldId)?.props, (id) => schema.get(id));
  const items = calculationSetting.choices(type);
  const chosen = {
    stepOf: () => ({
      items,
      chosen: [calculationSetting.chosen(calc)],
    }),
    onPick: (id: string) => {
      const next = calculationSetting.picked(settings, column.fieldId, id);
      void browserHost().writes.setFrameSetting(frameId, "calc", next);
      return "close" as const;
    },
  };
  const cell = "px-2 py-1 align-top text-meta";
  if (calc === undefined) {
    return (
      <td className={cn("group/column", cell)} data-calc-cell={column.fieldId}>
        <Reveal by="column" touch="rest">
          <ChoiceMenu
            className="rounded-xs px-1 text-faint-foreground pointer-coarse:min-h-6 hover:text-foreground"
            label={`Calculate ${column.label}`}
            {...chosen}
          >
            Calculate
          </ChoiceMenu>
        </Reveal>
      </td>
    );
  }
  // A stored calculation the column no longer offers shows nothing, and stays.
  if (!items.some(({ id }) => id === calc))
    return <td className={cell} data-calc-cell={column.fieldId} />;
  const counted = rows.map((row) => shownNode(row, schema));
  const valuesOf = fieldValuesOf(counted, [column], graph);
  const result = calculate(
    calc,
    counted.map((node) => valuesOf(node, column.fieldId)[0]),
  );
  const shown = result === null ? "–" : shownResult(result);
  return (
    <td className={cell} data-calc-cell={column.fieldId} data-calc={calc}>
      <span className="inline-flex items-baseline gap-1">
        <ChoiceMenu
          className="rounded-xs px-1 text-faint-foreground hover:text-muted-foreground"
          label={`${CALCULATION_LABELS[calc]} of ${column.label}: change`}
          {...chosen}
        >
          {CALCULATION_LABELS[calc]}
        </ChoiceMenu>
        <button
          type="button"
          className="rounded-xs px-0.5 font-medium text-foreground tabular-nums hover:bg-foreground/[0.06] disabled:cursor-default disabled:hover:bg-transparent"
          aria-label={`${CALCULATION_LABELS[calc]} of ${column.label}: ${shown}, copy`}
          title="Copy"
          data-calc-result="true"
          disabled={result === null}
          onClick={() => void copyText(shown, CALCULATION_LABELS[calc])}
        >
          {shown}
        </button>
      </span>
    </td>
  );
}

function SortIndicator({ sort, fieldId }: { sort: readonly SortSpec[]; fieldId: string }) {
  const spec = sort.find((s) => s.fieldId === fieldId);
  if (!spec) return null;
  return (
    <span className="text-micro font-bold text-muted-foreground">
      {spec.dir === "asc" ? "▲" : "▼"}
    </span>
  );
}

function ResizeHandle({ onMouseDown }: { onMouseDown: (e: React.MouseEvent) => void }) {
  return (
    <Reveal by="column" touch="focus" className="absolute top-0 right-0 bottom-0">
      <div
        className="flex h-full w-2 cursor-col-resize items-center justify-center"
        onMouseDown={onMouseDown}
      >
        <div className="w-0.5 h-3 bg-foreground/20 rounded-full" />
      </div>
    </Reveal>
  );
}
