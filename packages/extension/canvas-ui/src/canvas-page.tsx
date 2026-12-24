import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import {
  type CanvasDoc,
  type CanvasItemLink,
  type CanvasLint,
  type CanvasNode,
  CANVAS_EVENTS,
  CanvasView,
  boardOf,
  canvasMembership,
  lintCanvas,
  lintDiff,
  nextPageName,
  canvasPages,
  canvasWorld,
  controlLead,
  editItem,
  upsertCanvasEdge,
  upsertCanvasNode,
  viewpointFrames,
  type PresentAct,
} from "@kb/canvas";

import {
  browserHost,
  cn,
  navigate,
  NotFound,
  useAppearance,
  useAnswered,
  useGeneration,
  useNodes,
  useReplicaQueries,
  useSchema,
  ViewScripts,
  createViewLayout,
  type PointerKind,
  createViewEvents,
} from "@kb/ui-sdk";
import { useCanvasProjection } from "./use-canvas-projection";
import { CanvasOverlays } from "./canvas-overlays";
import { CanvasShortcutsSheet } from "./canvas-shortcuts-sheet";
import { CanvasStage } from "./canvas-stage";
import { CanvasViewWidget } from "./canvas-view-widget";
import { CanvasDock } from "./canvas-dock";
import { compactStage } from "./canvas-stage-layout";
import { useStageSize } from "./use-stage-size";
import { CanvasStylePanel } from "./canvas-style-panel";
import { CanvasLaserLayer } from "./canvas-laser-layer";
import { useCanvasCamera } from "./use-canvas-camera";
import type { ShownCameraProps } from "./use-shown-camera";
import { useStableActions } from "./use-stable-actions";
import { useCanvasDoc } from "./use-canvas-doc";
import { useCanvasPictures } from "./use-canvas-pictures";
import { CanvasFaceEditor } from "./canvas-face-editor";
import { useFaceEditing } from "./use-face-editing";
import { edgeFields } from "./canvas-edge-link";
import { createCanvasEdgeActions } from "./use-canvas-edge-actions";
import { useCanvasGestures } from "./use-canvas-gestures";
import { useCanvasKeyboard } from "./use-canvas-keyboard";
import { useCanvasTouch } from "./use-canvas-touch";
import { toggleFullscreen } from "./canvas-fullscreen";
import { useCanvasScreen } from "./use-canvas-screen";
import { CanvasScriptLayout } from "./canvas-script-layout";
import { useCanvasCapture } from "./canvas-capture";
import { togglesSelection, useCanvasSelection } from "./use-canvas-selection";
import { createCanvasNode } from "./canvas-api";
import { CANVAS_LIST_PATH, canvasPath } from "./routes";
import { CanvasPageStrip, type CanvasPageTab } from "./canvas-page-strip";
import { CanvasHeader } from "./canvas-header";
import { linkStep } from "./canvas-links";
import { cardIdAt, classifyCardPointer } from "./card-pointer";
import {
  drawsFromPress,
  pressPans,
  toolTakes,
  type CanvasChooser,
  type ToolState,
} from "./canvas-tool.ts";
import { CanvasCommentLayer } from "./canvas-comments";
import { CanvasLinkMarks } from "./canvas-link-marks";
import { CanvasCommentList, CommentsToggle } from "./canvas-comment-list";
import { useCanvasComments } from "./use-canvas-comments";

import { FIRST_GIZMO, NO_GIZMO, gizmoOn, type GizmoChoice, type SceneGizmo } from "./canvas-gizmo";
import { viewOfPan, type CanvasHitItem } from "./canvas-camera";
import { placeUnder } from "./canvas-faces";
import type { TransformCamera } from "./canvas-transform-input";
import { CanvasTransformGuides } from "./canvas-transform-guides";
import {
  EMPTY_SELECTION,
  deleteSelected,
  selectNode as selNode,
  selectionEmpty,
} from "./canvas-selection.ts";
import { CanvasContextMenu } from "./canvas-context-menu";
import { CanvasZoomMenu } from "./canvas-zoom-menu";
import { useCanvasContextMenu } from "./use-canvas-menu";
import {
  carriesItems,
  createPointerState,
  pointerReduce,
  type CanvasPointerEvent,
  type Point,
  type PointerResult,
  type PointerState,
} from "./canvas-pointer.ts";

/** The 3D projection's chunk: three loads only when a canvas is looked at in depth. */
const Canvas3dStage = lazy(() => import("./canvas-3d-stage"));

/** A lint as a script is told it: plain data. */
const told = ({ rule, ids, message }: CanvasLint) => ({ rule, ids: [...ids], message });

/** Open page `id` of a board, as its tab does. */
const openPage = (id: string) => navigate(canvasPath({ id }));

interface CanvasPageProps {
  canvasId: string;
  /** An item to show and select as the canvas opens: where a link to it leads. */
  item?: string;
  /** The view node it is shown through, when its route names one: whose camera it looks through. */
  viewNode?: string;
}

export function CanvasPage({ canvasId, item: arrival, viewNode }: CanvasPageProps) {
  const nodes = useNodes();
  const schema = useSchema();
  const queries = useReplicaQueries();
  const rev = useGeneration();
  const canvasNode = nodes.get(canvasId);

  const [pointerState, setPointerState] = useReducer(
    (_current: PointerState, next: PointerState) => next,
    createPointerState(),
  );
  const pointerRef = useRef(pointerState);
  pointerRef.current = pointerState;
  /** The showing camera, which every gesture is read through; the projection's, once it is up. */
  const cameraRef = useRef<() => TransformCamera>(() => ({
    view: viewOfPan(pointerState.pan, 1, { width: 1, height: 1 }),
    size: { width: 1, height: 1 },
  }));
  const isInteracting = useCallback(() => pointerRef.current.drag !== null, []);
  const {
    doc,
    docRef,
    cancelPreview,
    schedulePersist,
    previewDoc,
    flushPersist,
    undo: undoCanvasDoc,
    redo: redoCanvasDoc,
  } = useCanvasDoc({ canvasId, canvasNode, nodes, rev, isInteracting });
  const { camera, setCamera } = useCanvasCamera({ canvasId, viewNode, nodes });
  const appearance = useAppearance();
  const { pan, marqueeRect, snapGuides } = pointerState;

  const [zoom, setZoom] = useState(1);
  const [spaceDown, setSpaceDown] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [toolState, setToolState] = useState<ToolState>({ tool: "select" });
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const panning = pressPans(toolState, spaceDown);
  const [editingEdgeLabel, setEditingEdgeLabel] = useState<string | null>(null);
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const [gizmo, setGizmo] = useState<GizmoChoice>(FIRST_GIZMO);
  /** The mounted scene's gizmo, whose handles a script's drawing never lies over. */
  const [sceneGizmo, setSceneGizmo] = useState<SceneGizmo>(NO_GIZMO);
  /** The frame present mode stands at, by id, so a frame added or taken away elsewhere moves no slide; null when not presenting. */
  const [presentId, setPresentId] = useState<string | null>(null);

  const byId = useMemo(() => {
    const m = new Map<string, CanvasNode>();
    for (const n of doc.nodes) m.set(n.id, n);
    return m;
  }, [doc.nodes]);
  const membership = useMemo(() => canvasMembership(doc.nodes), [doc.nodes]);
  /** The frames the canvas is seen through: "go to frame" and present mode's slides. */
  const frames = useMemo(() => viewpointFrames(doc.nodes, membership), [doc.nodes, membership]);
  const presentIndex = frames.findIndex((frame) => frame.id === presentId);
  const presenting = presentIndex < 0 ? null : presentIndex;
  // The frame presented is gone: present mode ends, and nothing later brings it back.
  if (presentId !== null && presenting === null) setPresentId(null);

  const {
    enter,
    leave,
    onCardPointerDown,
    onEdgeClick,
    pressReaches,
    scope,
    selectedEdge: selectedEdgeObj,
    selectedItem,
    selection,
    selectionRef: selRef,
    setScope,
    setSelection,
  } = useCanvasSelection(doc, byId, membership);
  /** The events the canvas tells its scripts (`CANVAS_EVENTS`), on one channel for its life. */
  const [scriptEvents] = useState(createViewEvents);
  const [scriptLayout] = useState(createViewLayout);
  /**
   * An item pressed, in either projection: the scripts hear it, then the
   * press does what it does. A control (`controlLead`: locked, and leading
   * somewhere) is followed, unless a modifier asks to select it; anything
   * else is selected and moved.
   */
  const pressCard: typeof onCardPointerDown = (card, press, startMove) => {
    scriptEvents.emit({
      type: CANVAS_EVENTS.itemClick,
      target: card.id,
      value: { canvas: canvasId },
    });
    const lead = controlLead(card);
    if (lead !== undefined && !togglesSelection(press)) {
      follow(lead);
      return;
    }
    onCardPointerDown(card, press, startMove);
  };

  /** Opens an item's editor once the page has its face editing (`openEditor`, below). */
  const openEditorRef = useRef<(id: string) => void>(() => {});
  const applyPointerResult = useCallback(
    (next: PointerResult) => {
      pointerRef.current = next.state;
      setPointerState(next.state);
      if (next.selection) setSelection(next.selection);
      if (next.edit !== undefined) openEditorRef.current(next.edit);
      if (next.persist === "cancel") {
        cancelPreview();
        return;
      }
      if (!next.doc) return;
      if (next.persist === "silent") previewDoc(next.doc);
      else if (next.persist === "flush") void flushPersist(next.doc);
      else if (next.persist === "history") schedulePersist(next.doc);
    },
    [cancelPreview, flushPersist, schedulePersist, previewDoc, setSelection],
  );

  /** Where the pointer last was over either projection: where a modal transform begins. */
  const lastPointer = useRef<Point | null>(null);
  /** What made the last press on the stage (`useCanvasTouch`): how far it may wander and still be a click. */
  const pressedBy = useRef<PointerKind>("mouse");
  const dispatchPointer = useCallback(
    (event: CanvasPointerEvent): PointerResult => {
      if ("screen" in event) lastPointer.current = event.screen;
      const next = pointerReduce(pointerRef.current, event, {
        doc: docRef.current,
        membership,
        selection: selRef.current,
        scope,
        byId,
        ...cameraRef.current(),
        pointer: pressedBy.current,
      });
      applyPointerResult(next);
      return next;
    },
    [applyPointerResult, byId, docRef, membership, scope, selRef],
  );

  // A field whose target query has not answered yet is left out of the menu
  // until it has; the menu fills in as the answers arrive.
  const refFields = useAnswered(
    (run) =>
      selectedEdgeObj === null ? [] : edgeFields(selectedEdgeObj, { byId, nodes: schema, run }),
    [selectedEdgeObj, byId, schema],
  ).value;

  const stageRef = useRef<HTMLDivElement>(null);
  /** The page, which Full screen puts in full screen: its header and pages with the stage. */
  const pageRef = useRef<HTMLDivElement>(null);
  const projection = useCanvasProjection({
    camera,
    pan,
    zoom,
    stage: stageRef,
    setCamera,
    setZoom,
    dispatchPointer,
  });
  useLayoutEffect(() => {
    cameraRef.current = projection.camera;
  });
  const in3d = projection.shown === "3d";
  /** Where the pointer last was over the canvas, or the middle of it. */
  const pointerAt = () => {
    const { size } = projection.camera();
    return lastPointer.current ?? { x: size.width / 2, y: size.height / 2 };
  };
  const pictures = useCanvasPictures({
    docRef,
    schedulePersist,
    setSelection,
    upload: (file) => browserHost().writes.uploadAsset(file),
    camera: projection.camera,
    pointerAt,
    placementPoint: projection.placementPoint,
    stage: stageRef,
  });
  const faces = useFaceEditing({
    byId,
    in3d,
    rig: projection.rig,
    size: () => projection.camera().size,
    settled: projection.onViewSettled,
    select: (id) => setSelection(selNode(id)),
    enter,
  });
  /** An item's editor opened, in whichever projection is showing: what a placed text card, a double-click and ↵ open. */
  const openEditor = (id: string) => faces.onEdit(id, true);
  useLayoutEffect(() => {
    openEditorRef.current = openEditor;
  });
  /** What a tool placed with something chosen first opens: a card's node picker, an image's file chooser. */
  const choose = (chooser: CanvasChooser) => {
    const opens: Record<CanvasChooser, () => void> = {
      node: () => setPickerOpen(true),
      file: pictures.choose,
    };
    opens[chooser]();
  };
  /** What the canvas reads of kb around it: where its links lead, the threads on it. */
  const world = useMemo(() => canvasWorld(nodes.values()), [nodes]);
  const comments = useCanvasComments(canvasId, world);
  const {
    addKbNode,
    onDoubleClickStage,
    onModalPress,
    onPointerDownStage,
    onPointerMove,
    onPointerUp,
    onWheel,
    pressTool,
    setTool,
    setToolSticky,
    startEdge,
    startMoveForSelection,
    startResize,
    startRotate,
    viewportControls,
  } = useCanvasGestures({
    placementPoint: projection.placementPoint,
    docRef,
    pointerRef,
    pan,
    zoom,
    panning,
    toolState,
    dispatchPointer,
    schedulePersist,
    flushPersist,
    setPickerOpen,
    choose,
    edit: openEditor,
    comment: comments.start,
    setSelection,
    setToolState,
    setZoom,
  });

  const cancelPointer = useCallback(() => {
    dispatchPointer({ type: "pointer/cancel" });
  }, [dispatchPointer]);

  const viewport = projection.viewportOf(viewportControls);
  /** The stage stands its chrome compact on a phone, either way up, or in a side panel. */
  const compact = compactStage(useStageSize(stageRef));
  useCanvasTouch({ stage: stageRef, controls: viewport, pressedBy });
  const drawing = useCanvasCapture(projection.holdScene);
  useCanvasScreen({
    canvasId,
    doc,
    pan,
    zoom,
    shown: projection.shown,
    settled3d: projection.settled3d,
    stage: stageRef,
    selection,
    setSelection,
    camera: projection.camera,
    viewport,
    capture: drawing.capture,
  });
  const board = boardOf(world, canvasId);
  /** The nodes whose scripts run here: the board's, across its pages, and this page's. */
  const scripted = useMemo(
    () => (board === canvasId ? [canvasId] : [board, canvasId]),
    [board, canvasId],
  );
  useEffect(() => {
    scriptEvents.emit({
      type: CANVAS_EVENTS.selection,
      target: null,
      value: { canvas: canvasId, items: [...selection.nodeIds], edges: [...selection.edgeIds] },
    });
  }, [scriptEvents, canvasId, selection]);
  useEffect(() => {
    scriptEvents.emit({ type: CANVAS_EVENTS.page, target: canvasId, value: { board } });
  }, [scriptEvents, canvasId, board]);
  /** The lints of the document the scripts last heard about, so a change says what it made and cleared. */
  const heardLints = useRef<{
    readonly canvas: string;
    readonly doc: CanvasDoc;
    readonly lints: CanvasLint[];
  } | null>(null);
  const gesturing = pointerState.drag !== null;
  useEffect(() => {
    const before = heardLints.current;
    // The world moving under the same document is no change to it; nor is a gesture's
    // preview, which is heard once it is let go of, not on every frame of it.
    if (gesturing || (before?.canvas === canvasId && before.doc === doc)) return;
    const lints = lintCanvas(canvasId, doc, world);
    heardLints.current = { canvas: canvasId, doc, lints };
    // The first document of a page is where it stands, not a change.
    if (before?.canvas !== canvasId) return;
    const { new: made, resolved } = lintDiff(before.lints, lints);
    scriptEvents.emit({
      type: CANVAS_EVENTS.change,
      target: null,
      value: { canvas: canvasId, lints: { new: made.map(told), resolved: resolved.map(told) } },
    });
  }, [scriptEvents, canvasId, doc, world, gesturing]);
  /** An item on this canvas shown and selected; nothing when it is not on it. */
  const showItem = (id: string) => {
    const shown = byId.get(id);
    if (shown === undefined) return;
    setSelection(selNode(id));
    viewport.frame([shown]);
  };
  /** Go where `link` leads: out of kb, to another page, or to an item here. */
  const follow = (link: CanvasItemLink) => {
    const step = linkStep(link, canvasId, world);
    if (step === null) return;
    if (step.kind === "address") window.open(step.url, "_blank", "noopener,noreferrer");
    else if (step.kind === "path") navigate(step.path);
    else showItem(step.item);
  };
  /** Where the page's link marks and comments list reach back to it: handlers that last its life. */
  const overlayActions = useStableActions({
    follow,
    camera: projection.camera,
    frame: (items: readonly CanvasHitItem[]) => viewport.frame(items),
  });
  /** The pages of the board this canvas is on, each by its node's text (`canvasPages`). */
  const pages = useMemo<CanvasPageTab[]>(
    () =>
      canvasPages(world, canvasId).map((id) => {
        const text = world.textOf(id);
        return { id, label: text === undefined || text === "" ? "Untitled page" : text };
      }),
    [world, canvasId],
  );
  /** The page `step` on from this one; none past either end. */
  const turnPage = (step: 1 | -1) => {
    const next = pages[pages.findIndex((page) => page.id === canvasId) + step];
    if (next !== undefined) openPage(next.id);
  };
  /** Whether a new page is being made: a second press waits for it rather than making another. */
  const makingPage = useRef(false);
  /** A new page: a canvas under the board, named by the next free name, opened. */
  const newPage = async () => {
    if (makingPage.current) return;
    makingPage.current = true;
    try {
      const name = nextPageName(pages.map((page) => page.label));
      const id = await createCanvasNode(name, boardOf(world, canvasId));
      if (id !== null) openPage(id);
    } finally {
      makingPage.current = false;
    }
  };
  /** The item the route names, shown once as the canvas opens with it on. */
  const arrived = useRef<string | null>(null);
  useEffect(() => {
    if (arrival === undefined || !byId.has(arrival)) return;
    const at = `${canvasId}/${arrival}`;
    if (arrived.current === at) return;
    arrived.current = at;
    showItem(arrival);
  });
  const modal = pointerState.drag?.kind === "transform" && pointerState.drag.modal;
  const modalDrag = modal ? pointerState.drag : null;
  const contextMenu = useCanvasContextMenu(selection, setSelection);
  /** Present mode steps through the frames, flying to each face-on; past either end it stays. */
  const present = (act: PresentAct) => {
    const step = act === "next" ? 1 : act === "previous" ? -1 : 0;
    const at =
      act === "start" ? 0 : Math.max(0, Math.min(frames.length - 1, (presenting ?? 0) + step));
    const frame = act === "stop" ? undefined : frames[at];
    setPresentId(frame?.id ?? null);
    if (frame !== undefined) viewport.faceOn(frame);
  };
  const applyIntent = useCanvasKeyboard({
    cancelPointer,
    dispatchPointer,
    pointerAt,
    pastePictures: pictures.paste,
    pasteText: pictures.pasteText,
    transforming: () => {
      const drag = pointerRef.current.drag;
      return drag?.kind === "transform" && drag.modal;
    },
    presenting: () => presenting !== null,
    present,
    toolArmed: toolState.tool !== "select",
    scope,
    leaveScope: leave,
    byId,
    docRef,
    selRef,
    schedulePersist,
    undoCanvasDoc,
    redoCanvasDoc,
    setSelection,
    choose,
    setSpaceDown,
    setToolState,
    viewport,
    chooseProjection: projection.choose,
    openViewMenu: () => setViewMenuOpen(true),
    openShortcuts: () => setShortcutsOpen(true),
    edit: openEditor,
    follow,
    turnPage,
    fullscreen: () => void toggleFullscreen(pageRef.current),
  });

  const { onDeleteEdge, onFieldChange, onModeChange } = createCanvasEdgeActions({
    selectedEdge: selectedEdgeObj,
    byId,
    docRef,
    nodes: schema,
    queries,
    flushPersist,
    setSelection,
  });

  if (!canvasNode) {
    return (
      <NotFound
        what="Canvas"
        id={canvasId}
        back={{ label: "All canvases", path: CANVAS_LIST_PATH }}
      />
    );
  }

  const { size: stageSize } = projection.camera();
  /** What each layer drawn over the stage is told of the camera (`useShownCamera`). */
  const shownCamera: ShownCameraProps = {
    rig: projection.rig,
    in3d,
    pan,
    zoom,
    width: stageSize.width,
    height: stageSize.height,
  };
  return (
    <div ref={pageRef} className="flex h-full min-h-0 flex-col bg-background">
      <CanvasHeader
        compact={compact}
        canvasNode={canvasNode}
        pages={
          <CanvasPageStrip
            compact={compact}
            pages={pages}
            current={canvasId}
            onOpen={openPage}
            onNew={() => void newPage()}
          />
        }
        onAddNode={() => setPickerOpen(true)}
        zoom={
          <CanvasZoomMenu zoom={zoom} selection={selection} byId={byId} onIntent={applyIntent} />
        }
      />

      <div
        ref={stageRef}
        className="relative min-h-0 flex flex-1"
        onDragOver={pictures.onDragOver}
        onDrop={pictures.onDrop}
      >
        <div
          data-canvas-surface
          className={cn(
            "kb-projection-layer relative flex min-h-0 flex-1 touch-none",
            in3d && "pointer-events-none opacity-0",
          )}
          aria-hidden={in3d}
          onPointerDownCapture={(e) => {
            if (modal || e.button !== 0 || panning || e.altKey) return;
            const card = byId.get(cardIdAt(e.target) ?? "");
            // A press on empty canvas steps out of the group entered.
            if (card === undefined) {
              if (!e.shiftKey) setScope(null);
              return;
            }
            // The armed tool takes a press on an item it takes (`toolTakes`): a placing tool a frame's.
            const viewportEl = e.currentTarget.querySelector<HTMLElement>("[data-canvas-viewport]");
            const client = { x: e.clientX, y: e.clientY };
            const rect = viewportEl?.getBoundingClientRect();
            const { view, size } = projection.camera();
            const local = { x: client.x - (rect?.left ?? 0), y: client.y - (rect?.top ?? 0) };
            if (
              toolTakes(toolState.tool, card) &&
              pressTool({ place: placeUnder(view, size, local, card), item: card }, local)
            ) {
              e.preventDefault();
              e.stopPropagation();
              return;
            }
            // Its ports are the card's own: an edge may start from a member of any group.
            if (classifyCardPointer(e.target, undefined) === "chrome") return;
            // A member of a group not entered is part of its group: its own editor never takes the press.
            if (pressReaches(card)) return;
            e.preventDefault();
            e.stopPropagation();
            pressCard(card, e, (id) => startMoveForSelection(e, id));
          }}
          onContextMenu={contextMenu.open}
          onDoubleClickCapture={(e) => {
            const card = byId.get(cardIdAt(e.target) ?? "");
            if (modal || card === undefined || !enter(card)) return;
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          <CanvasStage
            doc={doc}
            nodes={nodes}
            byId={byId}
            selection={selection}
            pan={pan}
            zoom={zoom}
            panning={panning}
            toolState={toolState}
            editingEdgeLabel={editingEdgeLabel}
            edgeDrag={pointerState.drag?.kind === "edge" ? pointerState.drag : null}
            carrying={carriesItems(pointerState.drag)}
            snapGuides={snapGuides}
            marqueeRect={marqueeRect}
            onEditingEdgeLabelChange={setEditingEdgeLabel}
            onEdgeLabelCommit={(edge, label) => {
              const updated = { ...edge, label: label || undefined };
              if (!label) delete updated.label;
              schedulePersist(upsertCanvasEdge(docRef.current, updated));
            }}
            onCardSelect={(card) => setSelection(selNode(card.id))}
            onCardChange={(card) => schedulePersist(upsertCanvasNode(docRef.current, card))}
            onResizeStart={startResize}
            onRotateStart={startRotate}
            onPortDown={startEdge}
            onWheel={onWheel}
            onPointerDownStage={onPointerDownStage}
            onModalPress={onModalPress}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={cancelPointer}
            onDoubleClickStage={onDoubleClickStage}
            handleCardPointerDown={(card, event) => {
              pressCard(card, event, (id) => startMoveForSelection(event, id));
            }}
            handleEdgeClick={onEdgeClick}
            editing={faces.flat}
            onEdit={faces.onEdit}
          />
        </div>
        {projection.mounted3d && (
          <div
            data-canvas-surface
            className={cn(
              "kb-projection-layer absolute inset-0 touch-none",
              !in3d && "pointer-events-none opacity-0",
            )}
          >
            <Suspense fallback={null}>
              <Canvas3dStage
                key={projection.entry}
                doc={doc}
                nodes={nodes}
                selection={selection}
                rig={projection.rig}
                appearance={appearance}
                panning={panning}
                tool={toolState.tool}
                transforming={modal}
                gizmo={gizmo}
                onReady={projection.onSceneReady}
                onError={projection.onSceneError}
                onScene={(mounted) => {
                  drawing.onPainter(mounted);
                  setSceneGizmo(mounted?.gizmo ?? NO_GIZMO);
                }}
                onCardPress={pressCard}
                onCardDoubleClick={faces.doubleClick}
                dispatchPointer={dispatchPointer}
                onTap={(spot, press) => {
                  if (pressTool(spot, press.local)) return;
                  if (press.shiftKey) return;
                  setScope(null);
                  setSelection(EMPTY_SELECTION);
                }}
                onDraw={(spot, press) =>
                  drawsFromPress(toolState.tool) && pressTool(spot, press.local)
                }
                onViewSettled={projection.onViewSettled}
              />
            </Suspense>
          </div>
        )}
        <CanvasContextMenu
          at={contextMenu.at}
          selection={selection}
          byId={byId}
          onIntent={applyIntent}
          onClose={contextMenu.close}
        />
        <CanvasFaceEditor
          item={faces.deep}
          rig={projection.rig}
          size={() => projection.camera().size}
          onEdit={faces.onEdit}
          onChange={(item) => schedulePersist(upsertCanvasNode(docRef.current, item))}
        />
        <CanvasDock
          compact={compact}
          head={
            <>
              <CommentsToggle comments={comments} />
              <CanvasViewWidget
                {...shownCamera}
                compact={compact}
                projection={projection.target}
                selectionEmpty={selectionEmpty(selection)}
                frames={frames}
                menuOpen={viewMenuOpen}
                onMenuOpenChange={setViewMenuOpen}
                onIntent={applyIntent}
              />
            </>
          }
        >
          <CanvasStylePanel
            presenting={presenting !== null}
            item={selectedItem}
            edge={selectedEdgeObj}
            in3d={in3d}
            world={world}
            pages={pages.filter((page) => page.id !== canvasId)}
            onFollow={follow}
            onItemChange={(item) => schedulePersist(editItem(docRef.current, item))}
            refFields={refFields}
            onModeChange={(mode) => void onModeChange(mode)}
            onFieldChange={(fieldId) => void onFieldChange(fieldId)}
            onDelete={() => void onDeleteEdge()}
            onEdgeChange={(edge) => schedulePersist(upsertCanvasEdge(docRef.current, edge))}
          />
          <CanvasCommentList
            comments={comments}
            doc={doc}
            world={world}
            camera={overlayActions.camera}
            frame={overlayActions.frame}
          />
        </CanvasDock>
        {modalDrag?.kind === "transform" && modalDrag.input !== null && (
          <CanvasTransformGuides
            compact={compact}
            input={modalDrag.input}
            applied={modalDrag.applied}
            {...shownCamera}
          />
        )}
        <CanvasShortcutsSheet open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
        <CanvasScriptLayout
          {...shownCamera}
          selected={selection.nodeIds}
          gizmo={sceneGizmo}
          doc={doc}
          layout={scriptLayout}
        />
        <ViewScripts
          subjects={scripted}
          view={CanvasView}
          events={scriptEvents}
          layout={scriptLayout}
        />
        <CanvasLinkMarks
          {...shownCamera}
          doc={doc}
          world={world}
          onFollow={overlayActions.follow}
        />
        <CanvasCommentLayer
          {...shownCamera}
          doc={doc}
          world={world}
          tool={toolState.tool}
          stage={stageRef}
          comments={comments}
        />
        <CanvasLaserLayer stage={stageRef} on={presenting !== null} />
        <CanvasOverlays
          compact={compact}
          transforming={modal}
          scope={scope === null ? null : (byId.get(scope) ?? null)}
          onLeaveScope={leave}
          presenting={
            presenting === null
              ? null
              : { at: presenting, frames: frames.length, frame: frames[presenting] }
          }
          onPresent={present}
          onGroup={() => applyIntent({ type: "group" })}
          onUngroup={() => applyIntent({ type: "ungroup" })}
          canUngroup={[...selection.nodeIds].some((id) => membership.isGroup(id))}
          projection={projection.target}
          onProjectionChange={projection.choose}
          selection={selection}
          toolState={toolState}
          pickerOpen={pickerOpen}
          onToolChange={setTool}
          onToolDoubleClick={setToolSticky}
          onBringToFront={() => applyIntent({ type: "order", order: "front" })}
          onSendToBack={() => applyIntent({ type: "order", order: "back" })}
          onDeleteSelection={() => {
            schedulePersist(deleteSelected(docRef.current, selection));
            setSelection(EMPTY_SELECTION);
          }}
          onPickNode={addKbNode}
          onClosePicker={() => setPickerOpen(false)}
          gizmo={in3d ? gizmoOn(gizmo, doc.nodes, selection.nodeIds) : null}
          onGizmoChange={setGizmo}
        />
      </div>
    </div>
  );
}
