import { memo, useCallback, useMemo, useState, type ComponentType } from "react";
import { CaretDownIcon, CaretRightIcon } from "@phosphor-icons/react";
import {
  EDGE_FADE_CLASS,
  fieldsSectionProps,
  may,
  browserHost,
  Bullet,
  bulletClickIntent,
  cn,
  type FieldContext,
  type FieldEditorProps,
  type FieldValuesOf,
  fieldValuesOf,
  frameRows,
  groupWhere,
  type FrameSubject,
  isProjectedRow,
  isReferenceRow,
  type NodeMap,
  NodeRow,
  nodeTarget,
  type OutlineNode,
  type PropValue,
  resolveTableColumns,
  shownNode,
  shownNodeId,
  RefName,
  TagChipGroup,
  useDebugFields,
  useFieldEditor,
  useFollow,
  useGraphRead,
  useIsActive,
  useIsSelected,
  usePageGraph,
} from "@kb/ui-sdk";
import type { RefState } from "@kb/model";
import { laysOutLanes, localIdOf, type ParamsOf, type ViewFilter } from "@kb/views";
import { CollectionBoardView, CollectionCardsView } from "@kb/collections";
import { FrameAddRow } from "./add-row";
import { useViewBreakout, type ViewBreakout } from "./breakout";

/**
 * The two column views over one component: the board groups its cards into a
 * column per value of the field its params name, the cards view shows them
 * all in one grid.
 */
type ColumnsView =
  | {
      readonly key: typeof CollectionBoardView;
      readonly params: ParamsOf<typeof CollectionBoardView>;
    }
  | {
      readonly key: typeof CollectionCardsView;
      readonly params: ParamsOf<typeof CollectionCardsView>;
    };

interface BoardCardsViewProps {
  /** The frame the view lays out, and what its host draws each card with. */
  frame: FrameSubject;
  /** Which of the two views, with the settings it reads (`frameViewOf`). */
  view: ColumnsView;
  nodes?: NodeMap;
  /** What field values resolve against (`fieldContextOf`); the page's graph by default. */
  context?: FieldContext;
  widthPref?: "centered" | "full";
}

export function BoardCardsView({
  frame,
  view,
  nodes: nodesProp,
  context: contextProp,
  widthPref: widthPrefProp,
}: BoardCardsViewProps) {
  const { frameId, rowIds, isQuerySource, RowText, bulletPress, rowKey: instanceKeyFor } = frame;
  const Field = useFieldEditor();
  const generation = usePageGraph((s) => s.index?.generation ?? 0);
  const graph = useGraphRead();
  const storeNodes = graph.outline;
  const nodes = useMemo(
    () => nodesProp ?? storeNodes,
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- generation gates store map identity; the props path uses nodesProp
    [nodesProp, storeNodes, generation],
  );
  const frameNode = nodes.get(frameId);
  // Same rule as the table: displayed columns belong to the frame.
  const debugColumns = useDebugFields(frameId);

  // Column names and every field shown are schema, read from the whole graph
  // (`lib/schema.ts`), whatever projection the rows come from.
  const context = contextProp ?? graph;
  const schema = context.schema;

  // Grouping and order come from the shared owner: board columns and the flat
  // nav order are two views of one computation.
  const rows = useMemo(
    () => frameRows({ frameId, nodes, schema, view, rowIds }),
    [frameId, nodes, schema, view, rowIds],
  );
  const sorted = rows.ordered;
  const columns = rows.columns;
  const groupFieldId = rows.groupFieldId;
  const mode = localIdOf(view.key);

  const displayCols = useMemo(
    () => resolveTableColumns(view.params, sorted, schema, debugColumns),
    [view.params, sorted, schema, debugColumns],
  );

  const valuesOf = useMemo(() => {
    const drawn = columns.flatMap((column) => (column.collapsed ? [] : column.nodes));
    return fieldValuesOf(
      drawn.map((row) => shownNode(row, schema)),
      displayCols,
      graph,
    );
  }, [columns, displayCols, schema, graph]);

  const [dragNodeId, setDragNodeId] = useState<string | null>(null);
  const handleCardDragStart = useCallback((id: string) => {
    setDragNodeId(id);
  }, []);
  const handleCardDragEnd = useCallback(() => {
    setDragNodeId(null);
  }, []);

  const handleDropOnColumn = useCallback(
    (columnValue: PropValue | null) => {
      if (dragNodeId === null || groupFieldId === null || isQuerySource) return;
      void browserHost().writes.moveToGroup(dragNodeId, groupFieldId, columnValue);
      setDragNodeId(null);
    },
    [dragNodeId, groupFieldId, isQuerySource],
  );

  // A fold is a view setting: it is written to the view node, so every host
  // that names it shows the group folded (DESIGN-UI.md → Groups).
  const folded = "collapsed" in view.params ? view.params.collapsed : undefined;
  const toggleFold = useCallback(
    (key: string) => {
      if (folded === undefined) return;
      const next = folded.includes(key) ? folded.filter((held) => held !== key) : [...folded, key];
      void browserHost().writes.setFrameSetting(frameId, "collapsed", next);
    },
    [folded, frameId],
  );

  const breakout = useViewBreakout({
    frame,
    wants: view.key === CollectionBoardView,
    widthPref: widthPrefProp,
    mounted: frameNode !== undefined || rowIds !== undefined,
  });
  const { attach, scroller, className: breakoutClass, data: breakoutData } = breakout;

  if (!frameNode && !rowIds) return null;

  if (laysOutLanes(view)) {
    return (
      <Lanes
        rows={rows.rendered}
        keyFor={instanceKeyFor}
        frame={frame}
        filters={view.params.filters}
        context={context}
        breakout={breakout}
      />
    );
  }

  return (
    <div
      ref={view.key === CollectionBoardView ? scroller : attach}
      className={cn(
        "board-cards-view my-2",
        view.key === CollectionBoardView && ["overflow-x-auto", EDGE_FADE_CLASS],
        breakoutClass,
      )}
      data-board-cards-view="true"
      data-view-mode={mode}
      data-frame-id={frameId}
      data-breakout={breakoutData}
    >
      {view.key === CollectionCardsView ? (
        <div
          className="grid gap-2"
          style={{
            gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))",
          }}
          data-cards-grid="true"
        >
          {(columns[0]?.nodes ?? []).map((child) => (
            <ViewCard
              key={instanceKeyFor(child.id)}
              child={child}
              instanceKey={instanceKeyFor(child.id)}
              displayCols={displayCols}
              context={context}
              valuesOf={valuesOf}
              RowText={RowText}
              bulletPress={bulletPress}
              Field={Field}
              draggable={false}
            />
          ))}
          <div className={cn(AMONG_CARDS, "self-start py-2")}>
            <FrameAddRow frame={frame} filters={view.params.filters} label="Add a card" />
          </div>
        </div>
      ) : (
        <div className="flex items-start gap-3 min-w-max pb-2">
          {columns.map((col) => (
            <div
              key={col.key}
              className={cn(
                "shrink-0 rounded-md border border-foreground/[0.06] bg-foreground/[0.02]",
                col.collapsed ? "w-auto" : "w-64",
              )}
              data-board-column={col.key}
              data-collapsed={col.collapsed ? "true" : undefined}
              onDragOver={(e) => {
                if (isQuerySource || groupFieldId === null) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
              }}
              onDrop={(e) => {
                e.preventDefault();
                handleDropOnColumn(col.value);
              }}
            >
              <GroupHeader
                label={col.label || "All"}
                state={col.state}
                count={col.nodes.length}
                collapsed={col.collapsed}
                onToggle={() => toggleFold(col.key)}
              />
              {col.collapsed ? null : (
                <div className="flex flex-col gap-2 p-2 min-h-16">
                  {col.nodes.map((child) => (
                    <ViewCard
                      key={instanceKeyFor(child.id)}
                      child={child}
                      instanceKey={instanceKeyFor(child.id)}
                      displayCols={displayCols}
                      context={context}
                      valuesOf={valuesOf}
                      RowText={RowText}
                      bulletPress={bulletPress}
                      Field={Field}
                      draggable={
                        !isQuerySource &&
                        groupFieldId !== null &&
                        may({ kind: "value", id: shownNodeId(child), field: groupFieldId }) === true
                      }
                      onDragStart={handleCardDragStart}
                      onDragEnd={handleCardDragEnd}
                    />
                  ))}
                  <div className={AMONG_CARDS}>
                    <FrameAddRow
                      frame={frame}
                      filters={view.params.filters}
                      where={groupWhere(groupFieldId, col.value)}
                      label={`Add to ${col.label || "All"}`}
                    />
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** As far in as a card's own lines, for the add row that stands among cards. */
const AMONG_CARDS = "border border-transparent px-2";

/**
 * A frame's rows as lanes (DESIGN-UI.md → Lanes): side by side, each the
 * row's own text over the rows under it, which the host draws as it draws
 * them under a row in a list (`RowChildren`), so a lane edits, nests and
 * walks as the list does.
 */
function Lanes({
  rows,
  keyFor,
  frame,
  filters,
  context,
  breakout: { scroller, className, data },
}: {
  rows: readonly OutlineNode[];
  keyFor: (nodeId: string) => string;
  frame: FrameSubject;
  filters: readonly ViewFilter[];
  context: FieldContext;
  breakout: ViewBreakout;
}) {
  return (
    <div
      ref={scroller}
      className={cn("board-cards-view my-2 overflow-x-auto", EDGE_FADE_CLASS, className)}
      data-board-cards-view="true"
      data-view-mode="board"
      data-lanes="true"
      data-frame-id={frame.frameId}
      data-breakout={data}
    >
      <div className="flex items-start gap-3 min-w-max pb-2">
        {rows.length === 0 && (
          <p className="w-64 rounded-md border border-dashed border-foreground/15 px-3 py-4 text-ui text-faint-foreground">
            Each child of this node gets a lane here.
          </p>
        )}
        {rows.map((row) => (
          <Lane
            key={row.id}
            row={row}
            instanceKey={keyFor(row.id)}
            frame={frame}
            context={context}
          />
        ))}
        {/* As far in as a lane's own head. */}
        <div className="w-40 shrink-0 border border-transparent px-1 py-0.5">
          <FrameAddRow frame={frame} filters={filters} label="Add a lane" />
        </div>
      </div>
    </div>
  );
}

/** One lane: its head row, then the rows under it, always shown. */
function Lane({
  row,
  instanceKey,
  frame,
  context,
}: {
  row: OutlineNode;
  instanceKey: string;
  frame: FrameSubject;
  context: FieldContext;
}) {
  const isActive = useIsActive(row.id, instanceKey);
  const isSelected = useIsSelected(row.id, instanceKey);
  const follow = useFollow();
  const shown = shownNode(row, context.schema);
  const { RowText, RowChildren, bulletPress } = frame;
  return (
    <div
      className="w-72 shrink-0 rounded-md border border-foreground/[0.06] bg-foreground/[0.02] pb-1"
      data-lane={row.id}
    >
      <div
        className="border-b border-foreground/[0.06] px-1 py-0.5 font-medium"
        data-lane-head="true"
      >
        <NodeRow
          depth={0}
          nodeId={row.id}
          instanceKey={instanceKey}
          isSelected={isSelected}
          isActive={isActive}
          onRowClick={() => browserHost().selectNode(row.id, instanceKey)}
          bullet={
            <Bullet
              node={shown}
              collapsed={false}
              collapsible={false}
              isRef={isReferenceRow(row, isProjectedRow(instanceKey))}
              {...bulletPress(row.id, instanceKey)}
              onClick={(e) => {
                e.stopPropagation();
                // A lane always shows its rows, so its bullet opens it rather than folding.
                const intent = bulletClickIntent(e, false);
                if (intent !== "toggle") follow(nodeTarget(shownNodeId(row)), intent);
              }}
            />
          }
          content={
            <RowText node={row} instanceKey={instanceKey} isActive={isActive} tags={shown.tags} />
          }
        />
      </div>
      <div className="pt-1 pr-1">
        <RowChildren nodeId={row.id} instanceKey={instanceKey} depth={0} />
      </div>
    </div>
  );
}

/**
 * A group's header: its label and row count, as the one button that folds
 * and unfolds it, so Tab reaches it and Enter or Space toggles it.
 */
function GroupHeader({
  label,
  state,
  count,
  collapsed,
  onToggle,
}: {
  label: string;
  state: RefState;
  count: number;
  collapsed: boolean;
  onToggle: () => void;
}) {
  const Caret = collapsed ? CaretRightIcon : CaretDownIcon;
  return (
    <button
      type="button"
      className={cn(
        "flex w-full items-center gap-1 px-2 py-1.5 text-left text-label font-medium text-faint-foreground",
        "rounded-t-md -outline-offset-2 hover:text-muted-foreground",
        !collapsed && "border-b border-foreground/[0.06]",
      )}
      aria-expanded={!collapsed}
      aria-label={`${label}, ${count} ${count === 1 ? "row" : "rows"}`}
      title={collapsed ? `Unfold ${label}` : `Fold ${label}`}
      data-group-header="true"
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
    >
      <Caret size={10} weight="bold" aria-hidden="true" />
      <RefName className="truncate" name={label} state={state} />
      <span className="text-faint-foreground" data-group-count="true">
        {count}
      </span>
    </button>
  );
}

const ViewCard = memo(function ViewCard({
  child,
  instanceKey,
  displayCols,
  context,
  valuesOf,
  RowText,
  bulletPress,
  Field,
  draggable,
  onDragStart,
  onDragEnd,
}: {
  child: OutlineNode;
  instanceKey: string;
  displayCols: Array<{ fieldId: string; label: string }>;
  /** What the card's field values resolve against (`fieldContextOf`). */
  context: FieldContext;
  valuesOf: FieldValuesOf;
  RowText: FrameSubject["RowText"];
  bulletPress: FrameSubject["bulletPress"];
  Field: ComponentType<FieldEditorProps>;
  draggable: boolean;
  onDragStart?: (id: string) => void;
  onDragEnd?: () => void;
}) {
  const isActive = useIsActive(child.id, instanceKey);
  const isSelected = useIsSelected(child.id, instanceKey);
  const follow = useFollow();
  // A card that is dragged between groups is carried by the card itself.
  const press = bulletPress(child.id, instanceKey);
  // The card's content is the shown node's (`lib/contextual-ref`); the card is `child`.
  const shown = shownNode(child, context.schema);

  return (
    <div
      className={cn(
        "view-card rounded-md border border-foreground/[0.06] bg-background p-2",
        draggable && "cursor-grab active:cursor-grabbing",
      )}
      data-view-card="true"
      data-node-id={child.id}
      data-instance-key={instanceKey}
      draggable={draggable}
      onDragStart={(e) => {
        if (!draggable) return;
        e.dataTransfer.setData("text/plain", child.id);
        e.dataTransfer.effectAllowed = "move";
        onDragStart?.(child.id);
      }}
      onDragEnd={() => onDragEnd?.()}
    >
      <NodeRow
        depth={0}
        nodeId={child.id}
        instanceKey={instanceKey}
        isSelected={isSelected}
        isActive={isActive}
        onRowClick={() => browserHost().selectNode(child.id, instanceKey)}
        bullet={
          <Bullet
            node={shown}
            collapsed={child.collapsed}
            collapsible={false}
            isRef={isReferenceRow(child, isProjectedRow(instanceKey))}
            {...(draggable ? { onMenu: press.onMenu } : press)}
            onClick={(e) => {
              e.stopPropagation();
              // A card's bullet cannot toggle: its children are not drawn.
              const intent = bulletClickIntent(e, false);
              if (intent !== "toggle") follow(nodeTarget(shownNodeId(child)), intent);
            }}
          />
        }
        content={<RowText node={child} instanceKey={instanceKey} isActive={isActive} tags={[]} />}
      />
      {shown.tags.length > 0 && (
        <div className="mt-1 flex flex-wrap gap-0.5 pl-1">
          <TagChipGroup node={shown} />
        </div>
      )}
      {displayCols.length > 0 && (
        <div className="mt-1 flex flex-col gap-0.5" {...fieldsSectionProps(shown.id, instanceKey)}>
          {displayCols.map((col) => (
            <Field
              key={col.fieldId}
              depth={-1}
              instanceKey={instanceKey}
              nodeId={shown.id}
              fieldId={col.fieldId}
              label={col.label}
              values={valuesOf(shown, col.fieldId)}
              context={context}
            />
          ))}
        </div>
      )}
    </div>
  );
});
