/**
 * The sdk's hooks: React readings of `BrowserHost`, each a statically known
 * hook over the host's subscribe and reads. A feature calls these, never a
 * store, and the host holds no hook of its own (see `sdk/host.ts`).
 */
import { type DependencyList, useContext, useMemo, useSyncExternalStore } from "react";
import type { WireNode } from "@kb/contracts";
import { familyDefaultViewOf } from "@kb/model";

import type { NodeTextHostBinding } from "./components/node-text-host";
import { useNodeTextBindingThrough } from "./components/node-text-port";
import type { EdnRunner } from "./query";
import { answerMessage, type QueryRead, type QueryAnswers } from "./lib/replica-queries";
import {
  type Answered,
  type AnsweredPart,
  useAnsweredPartThrough,
  useAnsweredThrough,
  useAnswersOf,
  useQueryReadThrough,
} from "./lib/use-replica-queries.ts";
import { OpenNodeContext, useFollowThrough, type Follow } from "./lib/follow";
import { useGraphReadThrough, type GraphRead } from "./lib/graph-read";
import type { RefLook } from "./lib/md-edit";
import { usePaneScreenThrough, type PaneCarryOut, type PaneReport } from "./lib/pane-screen";
import { schemaOf, type SchemaIndex } from "./lib/schema";
import type { NodeMap, OutlineNode } from "./lib/types";
import type { PageGraphState } from "./lib/page-graph";
import { usePane } from "./lib/pane";
import type { Appearance, Prefs } from "./lib/theme";
import { browserHost, type BrowserHost } from "./host";
import { type FrameViewKey, FRAME_VIEW_FAMILY, isFrameViewKey } from "@kb/views";

import { familyViews, ViewPoint } from "./lib/view-point.ts";
import { useContributions } from "./lib/plugins.ts";
import type { PageActivity } from "./lib/page-activity.ts";

import { type FrameView, frameViewNodeOf, frameViewThrough } from "./lib/frame-view";
import type { FamilyView } from "./lib/view-key";

/** What `read` answers of the host, re-read whenever the host changes. */
function useHostValue<T>(read: (host: BrowserHost) => T): T {
  const host = browserHost();
  const snapshot = () => read(host);
  return useSyncExternalStore(host.subscribe, snapshot, snapshot);
}

/** A node of the live graph; undefined for no id or no such node. */
export function useNode(id: string | undefined): OutlineNode | undefined {
  return useHostValue((host) => (id === undefined ? undefined : host.node(id)));
}

/** Every node of the live graph. */
export function useNodes(): NodeMap {
  return useHostValue((host) => host.nodes());
}

/** The live graph's schema. */
export function useSchema(): SchemaIndex {
  return useHostValue((host) => host.schema());
}

/**
 * A node text host's binding in `instanceKey`, through the page's host: the
 * same body the shell binds its own text hosts with (`useNodeTextBindingThrough`).
 */
export function useNodeTextBinding(instanceKey: string | undefined): NodeTextHostBinding {
  return useNodeTextBindingThrough(browserHost(), instanceKey);
}

/** Whether any node's text is being edited. */
function useEditing(): boolean {
  return useHostValue((host) => host.editing());
}

/**
 * What the owner is doing on the page now (`PageActivity`): the one input a
 * backdrop reacts to, read through the host like any other page state.
 */
export function usePageActivity(): PageActivity {
  const editing = useEditing();
  const writes = useGeneration();
  const events = useHostValue((host) => host.events());
  return useMemo(() => ({ ...events, editing, writes }), [events, editing, writes]);
}

/** Whether a node is being edited in this instance. */
export function useIsActive(nodeId: string, instanceKey: string): boolean {
  return useHostValue((host) => host.isActive(nodeId, instanceKey));
}

/** Whether the row drawn at `instanceKey` is open. */
export function useIsOpen(instanceKey: string): boolean {
  return useHostValue((host) => host.isOpen(instanceKey));
}

/** Whether a node is selected in this instance. */
export function useIsSelected(nodeId: string, instanceKey: string): boolean {
  return useHostValue((host) => host.isSelected(nodeId, instanceKey));
}

/**
 * Report what this view shows for the pane it is drawn in, and carry out the
 * commands sent to it with `carryOut`, until it unmounts (`lib/pane-screen`).
 */
export function usePaneScreen(report: PaneReport, carryOut: PaneCarryOut): void {
  usePaneScreenThrough(browserHost().screen, report, carryOut);
}

/** The replica's query answers, or null before the graph has loaded. */
export function useReplicaQueries(): QueryAnswers | null {
  return useHostValue((host) => host.queries());
}

/** Which answers the page has, moving when any arrives (`useAnswersOf`). */
export function useAnswers(): number {
  return useAnswersOf(useReplicaQueries());
}

/** `edn`'s answer from the replica, kept live while this component is mounted. */
function useQueryAnswer(edn: string | null): QueryRead {
  const host = browserHost();
  return useQueryReadThrough(useReplicaQueries(), edn, host.subscribe);
}

/**
 * What `read` makes of the replica's answers to the queries it asks
 * (`useAnsweredThrough`): read again when `deps` change or an answer it read
 * arrives, its queries kept live while mounted.
 */
export function useAnswered<T>(read: (run: EdnRunner) => T, deps: DependencyList): Answered<T> {
  const host = browserHost();
  return useAnsweredThrough(useReplicaQueries(), host.subscribe, read, deps);
}

/** `useAnswered` for one part of a page, which says itself that a query failed (`useAnsweredPartThrough`). */
export function useAnsweredPart<T>(
  key: string,
  read: (run: EdnRunner) => T,
  deps: DependencyList,
): AnsweredPart<T> {
  const host = browserHost();
  return useAnsweredPartThrough(useReplicaQueries(), host.subscribe, key, read, deps);
}

/** The graph's nodes as they came over the wire. */
export function useWireNodes(): WireNode[] {
  return useHostValue((host) => host.wireNodes());
}

/** The replica's mutation counter: it moves on every change the replica takes. */
export function useGeneration(): number {
  return useHostValue((host) => host.graph.state().index?.generation ?? 0);
}

/** A query node's rows, or why there are none. */
export interface QueryNodeRows {
  readonly rows: unknown[][] | null;
  readonly error: string | null;
  /**
   * The run took longer than its budget: `error` says so, and no number of
   * rows is known — a slow query is not a large one.
   */
  readonly overBudget: boolean;
}

/**
 * A query node's rows: the replica's answer to its EDN, kept live as the
 * replica moves (`useQueryAnswer`). Null rows and no error while unanswered.
 */
export function useQueryRows(edn: string | null): QueryNodeRows {
  const { answer } = useQueryAnswer(edn);
  if (edn === null || answer === null) return { rows: null, error: null, overBudget: false };
  return answer.kind === "rows"
    ? { rows: answer.rows, error: null, overBudget: false }
    : { rows: null, error: answerMessage(answer), overBudget: answer.kind === "over-budget" };
}

/** How references in rendered text read, for `MdView`'s `refs`. */
export function useRefLook(): RefLook {
  return useHostValue((host) => host.refLook());
}

/** How a pointer in rendered text is followed from where the caller is drawn, for `MdView`'s `onFollow`. */
export function useFollow(): Follow {
  return useFollowThrough(browserHost().follow);
}

/** What the page is painted in, resolved. */
export function useAppearance(): Appearance {
  return useHostValue((host) => host.appearance());
}

/** What `select` answers of the device-level preferences, re-read when they change. */
export function usePrefs<T>(select: (prefs: Prefs) => T): T {
  return useHostValue((host) => select(host.prefs()));
}

/**
 * What `select` answers of the page's graph state, re-read when the graph
 * moves. `select` answers a value of the state, or one built once per
 * snapshot (`schemaOf`), so a reader re-renders only when it changes.
 */
export function usePageGraph<T>(select: (state: PageGraphState) => T): T {
  const { graph } = browserHost();
  const snapshot = () => select(graph.state());
  return useSyncExternalStore(graph.subscribe, snapshot, snapshot);
}

/** The page's graph, read by this component: it re-renders when what it read changes. */
export function useGraphRead(): GraphRead {
  return useGraphReadThrough(browserHost());
}

/** Open a node as the page around the caller: its pane's location, else the zoom. */
export function useOpenNode(): (id: string) => void {
  return useContext(OpenNodeContext) ?? browserHost().zoomTo;
}

/** Whether a node shows its debug fields. */
export function useDebugFields(nodeId: string): boolean {
  return useHostValue((host) => host.debugFields.ids().has(nodeId));
}

/** Every node showing its debug fields: what a menu row reads to say which way it switches. */
export function useDebugFieldIds(): ReadonlySet<string> {
  return useHostValue((host) => host.debugFields.ids());
}

/** Whether a person showed frame `frameId`'s view toolbar, or hid it; undefined while they did neither. */
export function useViewToolbarChosen(frameId: string): boolean | undefined {
  return useHostValue((host) => host.viewToolbars.chosen()[frameId]);
}

/** Whether the node palette is open. */
export function useNodePaletteOpen(): boolean {
  return useHostValue((host) => host.nodePaletteOpen());
}

/** Whether the pane the caller is drawn in is the focused one (`BrowserHost.focusedPane`). */
export function usePaneFocused(): boolean {
  const pane = usePane();
  return useHostValue((host) => host.focusedPane() === pane);
}

/** The frame views provided, in their pickers' order: live, as `ViewPoint` holds them. */
export function useFrameViews(): readonly FamilyView<FrameViewKey>[] {
  const views = useContributions(ViewPoint);
  return useMemo(() => familyViews(views, isFrameViewKey), [views]);
}

/** Just their keys: what a frame's view node resolves against (`frameViewOf`). */
function useFrameViewKeys(): readonly FrameViewKey[] {
  const views = useFrameViews();
  return useMemo(() => views.map((view) => view.key), [views]);
}

/**
 * The view node `frame` shows its children through, live, read from the
 * schema (the whole graph, `frameViewNodeOf`): the store is read for that
 * one node, so a host re-renders when its view node changes and not otherwise.
 */
export function useFrameViewNode(frame: OutlineNode | undefined): OutlineNode | undefined {
  return usePageGraph((s) => frameViewNodeOf(frame, schemaOf(s)) ?? undefined);
}

/** The view `frame` shows its children in, live (`frameViewOf`). */
export function useFrameView(frame: OutlineNode | undefined): FrameView | null {
  const views = useFrameViewKeys();
  const viewNode = useFrameViewNode(frame);
  const defaultOption = usePageGraph((s) =>
    familyDefaultViewOf(FRAME_VIEW_FAMILY, (id) => schemaOf(s).get(id)),
  );
  return useMemo(
    () => frameViewThrough(frame, viewNode ?? null, views, defaultOption),
    [frame, viewNode, views, defaultOption],
  );
}
