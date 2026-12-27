import { memo, useCallback } from "react";
import { ArrowSquareOutIcon } from "@phosphor-icons/react";
import {
  browserHost,
  Bullet,
  bulletClickIntent,
  type CarryPress,
  cn,
  guideLineStyle,
  isProjectedRow,
  isRowOpen,
  NodeRow,
  nodeTarget,
  openReferenceKey,
  outlineInstanceKey,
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
  useNode,
  useNodePaletteOpen,
  usePane,
} from "@kb/ui-sdk";
import { extensionNodeId } from "@kb/model";
import { showsChildCounts } from "@kb/outline";
import { useOutlineStore } from "./outline.store";
import { carryRow } from "./row-drag";

import { FieldsSection } from "./fields-section";
import { RowChildren } from "./frame-view-slot";
import { DescriptionLine } from "./description-line";
import { NodeContent } from "./node-content";
import { RowCheck } from "./row-check";
import { checkedTextClass, rowCheckOf } from "./row-check-state";
import { RowPreview } from "./row-preview";
import { useRowRest } from "./row-rest";
import { openIn, useRowOpening, useRowView } from "./row-opening";
import { QueryResultsSection } from "./query-results";
import { useNodeKeyDown } from "./use-node-keydown";
import { openReferencesOf, opensInPlace } from "./open-references";
import { ViewToolbar } from "./view-toolbar";
import { ViewControl } from "./view-control";
import { useViewSaid } from "./view-toolbar-shown";

interface NodeBlockProps {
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
  nodeId,
  depth,
  instanceKey: instanceKeyProp,
  className,
}: NodeBlockProps) {
  // The row depends on the nodes it reads — its own, the one it shows, the
  // definitions its fields and tags name — not on the whole graph.
  const { outline, schema } = useGraphRead();
  const node = outline.get(nodeId);
  // The outline family's own settings, read once off its node.
  const outlineFamily = useNode(extensionNodeId("outline"));
  const countChildren = showsChildCounts(outlineFamily);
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
  const open = useOutlineStore(
    (s) => node !== undefined && isRowOpen(node, instanceKey, s.expansion),
  );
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

  // The bullet's menu gesture (a right click, a held finger) opens the node
  // menu on this row, as ⌘K does on a selected or an edited one.
  const handleBulletMenu = useCallback(() => {
    if (!isActive) selectNode(nodeId, instanceKey);
    browserHost().setNodePaletteOpen(true);
  }, [isActive, selectNode, nodeId, instanceKey]);

  // The bullet carries its row (`row-drag`); a projected row has no place of its own to leave.
  const handleBulletCarry = useCallback(
    (press: CarryPress) => carryRow(press, nodeId, instanceKey),
    [nodeId, instanceKey],
  );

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
  const viewSaid = useViewSaid(shownId, frameView);
  // The view the shown node's tag opens it in: on its tag's chip, and how the row shows the node.
  const opening = useRowOpening(shown);
  // The view the shown node's tag draws its row as, in place of its text.
  const rowView = useRowView(shown);
  const pane = usePane();

  if (!node || !shown) return null;

  const check = rowCheckOf(shown, schema);
  const chrome = resolveRowChrome({
    node,
    schema,
    view: frameViewKey,
    instanceKey,
    open,
    showDebugFields,
    revealed: opening?.revealed,
    viewSaid,
  });

  const block = (
    <div
      className={cn("node-block relative", className)}
      data-node-block="true"
      data-node-id={nodeId}
      data-instance-key={instanceKey}
    >
      <div className="relative flex items-center" onClickCapture={handleShiftClick}>
        {/* The row's line, which its view control shows with: never the rows under it. */}
        <div className="group/node relative flex-1 min-w-0">
          <NodeRow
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
              <Bullet
                node={shown}
                collapsed={!open}
                collapsible={chrome.isExpandable}
                countChildren={countChildren}
                isRef={chrome.bulletIsRef}
                onMouseDown={pressKeepsKeyboard}
                onClick={handleBulletClick}
                onMenu={handleBulletMenu}
                onCarry={isProjectedRow(instanceKey) ? undefined : handleBulletCarry}
              />
            }
            lead={
              check === null ? undefined : (
                <RowCheck nodeId={nodeId} instanceKey={instanceKey} check={check} />
              )
            }
            subtitle={<DescriptionLine rowId={nodeId} nodeId={shownId} instanceKey={instanceKey} />}
            content={
              <NodeContent
                node={node}
                instanceKey={instanceKey}
                isActive={isActive}
                tags={shown.tags}
                rowView={rowView?.key ?? null}
                trailing={
                  chrome.showsViewControl ? (
                    <ViewControl frameId={shownId} view={frameViewKey} by="node" />
                  ) : undefined
                }
                textClassName={checkedTextClass(check)}
                tagAction={
                  opening === null
                    ? undefined
                    : {
                        tag: opening.tag,
                        label: `Open in ${opening.label}`,
                        icon: <ArrowSquareOutIcon size="1em" weight="bold" />,
                        run: () => openIn(pane, shownId, opening.key),
                      }
                }
                onActivate={handleActivate}
                onKeyDown={handleKeyDown}
              />
            }
          />
        </div>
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

          <FieldsSection nodeId={shownId} depth={depth} instanceKey={instanceKey} />

          {chrome.showsQueryResults ? (
            <QueryResultsSection
              nodeId={shownId}
              depth={depth}
              view={frameViewKey}
              frameInstanceKey={instanceKey}
              renderNode={(row) => <NodeBlock key={row.instanceKey} {...row} />}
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
