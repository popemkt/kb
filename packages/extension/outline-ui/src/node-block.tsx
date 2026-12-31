import { memo, useContext, useCallback, useMemo } from "react";
import {
  Bullet,
  bulletClickIntent,
  cn,
  GLYPH_COLUMN,
  guideLineStyle,
  HANGING_GLYPH,
  isRowOpen,
  NodeRow,
  nodeTarget,
  openReferenceKey,
  outlineInstanceKey,
  pointMark,
  type OutlineNode,
  pressKeepsKeyboard,
  resolveRowChrome,
  RowTabProvider,
  type SchemaIndex,
  shownNode,
  showsAncestor,
  useDebugFields,
  useFollow,
  useFrameView,
  useGraphRead,
  rowTextReadOnlyReason,
  useNodePaletteOpen,
} from "@kb/ui-sdk";
import { useOutlineStore } from "./outline.store";
import { bulletPress } from "./bullet-press";

import { RowChildren } from "./frame-view-slot";
import { useDescriptionShown } from "./description-state";
import { NodeContent } from "./node-content";
import { checkedTextClass } from "./row-check-state";
import { RowPreview } from "./row-preview";
import { useRowRest } from "./row-rest";
import { fieldGroups, RowPartPoint, useRowPlan } from "./row-plan";
import { QueryResultsSection } from "./query-results";
import { useNodeKeyDown } from "./use-node-keydown";
import { openReferencesOf, opensInPlace } from "./open-references";
import { ViewToolbar } from "./view-toolbar";
import { useToolbarState } from "./view-toolbar-shown";

import { PreviewContext, useSpared } from "./layout-preview";
interface NodeBlockProps {
  /** A projection can hold the row open without changing the node's expansion. */
  readonly expanded?: boolean;
  nodeId: string;
  depth: number;
  /**
   * Stable render-instance id (parent-path or ref-container + nodeId). Whether
   * the row is a projected row is read from it (`isProjectedRow`).
   */
  instanceKey?: string;
  /** The row's class from its place in its list (`backdropClassAt`). */
  className?: string | undefined;
}

/** The node a row shows (`shownNode`), and its id even before the row's node loads. */
function rowShows(
  nodeId: string,
  node: OutlineNode | undefined,
  schema: SchemaIndex,
): { shown: OutlineNode | undefined; shownId: string } {
  if (!node) return { shown: undefined, shownId: nodeId };
  const shown = shownNode(node, schema);
  return { shown, shownId: shown.id };
}

export const NodeBlock = memo(function NodeBlock({
  expanded,
  nodeId,
  depth,
  instanceKey: instanceKeyProp,
  className,
}: NodeBlockProps) {
  // The row depends on the nodes it reads — its own, the one it shows, the
  // definitions its fields and tags name — not on the whole graph.
  const { outline, schema, isVirtual } = useGraphRead();
  const node = outline.get(nodeId);
  const activateNode = useOutlineStore((s) => s.activateNode);
  const selectNode = useOutlineStore((s) => s.selectNode);
  const toggleCollapse = useOutlineStore((s) => s.toggleCollapse);
  const follow = useFollow();
  // Everything the row draws is its shown node's: for a contextual reference,
  // the target (`lib/contextual-ref`). Its place — selection, collapse, the
  // instance key, the keymaps — stays `nodeId`.
  const { shown, shownId } = rowShows(nodeId, node, schema);
  const showDebugFields = useDebugFields(shownId);

  const instanceKey = instanceKeyProp ?? outlineInstanceKey(nodeId, outline);
  // Focus is this instance's or not: a row re-renders when it gains or loses
  // it, not whenever it moves between other rows.
  const isActive = useOutlineStore(
    (s) => s.activeNodeId === nodeId && s.activeInstanceKey === instanceKey,
  );
  const isSelected = useOutlineStore(
    (s) => s.selectedNodeId === nodeId && s.selectedInstanceKey === instanceKey,
  );
  // Open or closed is this place's: a row re-renders when its own choice moves.
  const opened = useOutlineStore(
    (s) => node !== undefined && isRowOpen(node, instanceKey, s.expansion),
  );
  const open = expanded ?? opened;
  // A row of a range the selection's head is elsewhere in.
  // A row of a range of several rows, the head among them: drawn as one band.
  const inRange = useOutlineStore(
    (s) => s.selectedKeys.size > 1 && s.selectedKeys.has(instanceKey),
  );
  const extendSelection = useOutlineStore((s) => s.extendSelection);
  // Where Tab stops in a tree of rows: at this one, and at what it draws, while the keyboard rests on it.
  const { isResting, holdsTab } = useRowRest(instanceKey);
  const nodePaletteOpen = useNodePaletteOpen();
  const isPaletteAnchor = nodePaletteOpen && (isSelected || isActive);

  // The one bullet rule (`bulletClickIntent`), reference rows included: a
  // plain click toggles, a modifier click follows to the node the row shows —
  // for a contextual reference, the original. (Also the guide-line strip's.)
  const handleBulletClick = useCallback(
    (e: React.MouseEvent) => {
      const intent = bulletClickIntent(e, true);
      if (intent === "toggle") toggleCollapse(instanceKey);
      else follow(nodeTarget(shownId), intent);
    },
    [toggleCollapse, follow, shownId, instanceKey],
  );

  const press = useMemo(() => bulletPress(nodeId, instanceKey), [nodeId, instanceKey]);

  const handleActivate = useCallback(
    (cursorPos?: number) => {
      activateNode(nodeId, cursorPos, instanceKey);
    },
    [activateNode, nodeId, instanceKey],
  );

  const handleRowSelect = useCallback(
    (e: React.SyntheticEvent) => {
      if (e.target === e.currentTarget) {
        selectNode(nodeId, instanceKey);
      }
    },
    [selectNode, nodeId, instanceKey],
  );

  const handleKeyDown = useNodeKeyDown({ nodeId, instanceKey });

  // GAP [[01M7CY02KHSSAAENWJ67EA1EPH]]: no touch gesture makes a range yet.
  // Shift-click on a row moves the selection's head to it: a range. The
  // bullet's and a pointer's Shift-click open beside, and the row being
  // edited keeps Shift-click to select its text.
  const handleShiftClick = useCallback(
    (e: React.MouseEvent) => {
      if (!e.shiftKey || isActive) return;
      // A control's own Shift-click is the control's: an icon inside one is
      // drawn, not HTML, and is left to it as well.
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (target === null || target.closest("button, a, [data-kb-ref-id]") !== null) return;
      e.preventDefault();
      e.stopPropagation();
      extendSelection({ instanceKey });
    },
    [extendSelection, instanceKey, isActive],
  );

  // The view the shown node's children are shown in: the frame is the shown node.
  const frameView = useFrameView(shown);
  const frameViewKey = frameView?.key ?? null;
  const toolbar = useToolbarState(shownId, frameView);
  const { opening, rowView, draw, check, showByField, separate } = useRowPlan(shown, schema);

  const arranging = useContext(PreviewContext) !== null;
  const spared = useSpared(shown, schema);
  const description = useDescriptionShown(shownId, instanceKey);
  if (!node || !shown) return null;

  const chrome = resolveRowChrome({
    node,
    schema,
    view: frameViewKey,
    instanceKey,
    open,
    showDebugFields,
    revealed: opening?.revealed,
    showByField,
    viewSaid: toolbar.shown || toolbar.filtered,
  });

  const row = {
    ...description,
    arranging,
    fields: fieldGroups(chrome.fields, separate),
    node,
    shown,
    get locked() {
      return rowTextReadOnlyReason(node.id, node, schema, isVirtual) !== null;
    },
    instanceKey,
    depth,
    check,
    chrome,
    toolbar,
    view: frameViewKey,
  };
  const block = (
    <div
      className={cn("node-block relative", className)}
      data-node-block="true"
      {...pointMark(RowPartPoint)}
      data-node-id={nodeId}
      data-instance-key={instanceKey}
    >
      <div
        data-row-line
        className={cn("group/node relative transition-opacity", spared && "opacity-40")}
      >
        <div
          className="relative flex min-w-0 [&>.node-row]:min-w-0 [&>.node-row]:flex-1"
          onClickCapture={handleShiftClick}
        >
          <NodeContent
            node={node}
            instanceKey={instanceKey}
            isActive={isActive}
            tags={shown.tags}
            tagOpening={opening}
            rowView={rowView?.key ?? null}
            textClassName={checkedTextClass(check)}
            onActivate={handleActivate}
            onKeyDown={handleKeyDown}
            renderLine={({ words, ...text }) => {
              const bullet = (
                <Bullet
                  node={shown}
                  collapsed={!open}
                  collapsible={chrome.isExpandable}
                  isRef={chrome.bulletIsRef}
                  onMouseDown={pressKeepsKeyboard}
                  onClick={handleBulletClick}
                  {...press}
                />
              );
              const pieces = {
                ...text,
                count: !open && chrome.isExpandable ? shown.children.length : 0,
                trash: NodeContent.trashActions(node.id, instanceKey, schema),
              };
              const gutter = draw("gutter", row, pieces);
              const rightGutter = draw("rightGutter", row, pieces);
              const right = draw("right", row, pieces);
              const end = draw("end", row, pieces);
              const trailing =
                right === null && end === null ? null : (
                  <>
                    {right}
                    {end}
                  </>
                );
              return (
                <>
                  <NodeRow
                    className="[&>span:first-child]:min-w-max [&_.kb-text-trailing]:min-h-(--kb-text-line)"
                    depth={depth}
                    nodeId={nodeId}
                    instanceKey={instanceKey}
                    isSelected={isSelected || isPaletteAnchor}
                    inRange={inRange}
                    isActive={isActive}
                    isResting={isResting}
                    isOpen={chrome.isExpandable ? open : undefined}
                    onRowClick={handleRowSelect}
                    bullet={
                      gutter === null ? (
                        bullet
                      ) : (
                        <span className="inline-flex shrink-0 items-center">
                          <span
                            className="inline-flex shrink-0 justify-end"
                            style={{ ...HANGING_GLYPH, minWidth: GLYPH_COLUMN.width }}
                          >
                            {gutter}
                          </span>
                          {bullet}
                        </span>
                      )
                    }
                    lead={draw("before", row, pieces) ?? undefined}
                    subtitle={draw("under", row, pieces)}
                    content={words(trailing, draw("after", row, pieces))}
                  />
                  {rightGutter !== null && (
                    // Outside the row, as the left one is, where the pane leaves room for it.
                    // A padlock alone in End is there first.
                    <div
                      data-right-gutter=""
                      className="flex min-h-(--kb-text-line) shrink-0 items-center self-start @4xl:absolute @4xl:top-0 @4xl:left-full @4xl:ml-1 @4xl:[[data-row-line]:has([data-beside])_&]:ml-8"
                    >
                      {rightGutter}
                    </div>
                  )}
                </>
              );
            }}
          />
        </div>
        {draw("below", row)}
      </div>

      <OpenReferences
        node={node}
        shown={shown}
        schema={schema}
        instanceKey={instanceKey}
        depth={depth}
      />

      {opening !== null && <RowPreview nodeId={shownId} opening={opening} depth={depth} />}

      {chrome.showsChildContainer && (
        <div className="children-container relative">
          <div
            className="absolute top-0 bottom-2 w-5 cursor-pointer group/line"
            style={guideLineStyle(depth)}
            onMouseDown={pressKeepsKeyboard}
            onClick={handleBulletClick}
          >
            <div className="absolute left-[9px] top-0 bottom-0 w-px bg-foreground/[0.06] group-hover/line:bg-foreground/15 transition-colors duration-200" />
          </div>

          {chrome.showsQueryResults ? (
            <QueryResultsSection
              nodeId={shownId}
              depth={depth}
              view={frameViewKey}
              frameInstanceKey={instanceKey}
              renderNode={(result) => <NodeBlock key={result.instanceKey} {...result} />}
            />
          ) : (
            <ViewToolbar frameId={shownId} depth={depth + 1} />
          )}

          <RowChildren nodeId={nodeId} instanceKey={instanceKey} depth={depth + 1} />
        </div>
      )}
    </div>
  );
  return <RowTabProvider value={holdsTab}>{block}</RowTabProvider>;
});

/**
 * The references the row's text opens in place (DESIGN-UI.md → Contextual
 * references, "A reference in the text opens in place"), each its target's
 * projected row, first under the row and drawn whether the row is open or
 * not. A row that repeats one above it draws none, as it draws no children.
 */
function OpenReferences({
  node,
  shown,
  schema,
  instanceKey,
  depth,
}: {
  node: OutlineNode;
  shown: OutlineNode;
  schema: SchemaIndex;
  instanceKey: string;
  depth: number;
}) {
  const references = useOutlineStore((s) => s.openReferences);
  if (!opensInPlace(instanceKey) || showsAncestor(instanceKey, node, schema)) return null;
  return openReferencesOf(references, shown.id, shown.text).map((id) => {
    const key = openReferenceKey(shown.id, id);
    return <NodeBlock key={key} nodeId={id} instanceKey={key} depth={depth + 1} />;
  });
}
