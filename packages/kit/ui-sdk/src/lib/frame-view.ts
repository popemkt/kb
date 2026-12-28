/**
 * A frame's view, read from the graph: the view node a frame shows its
 * children through, the settings that node holds, and which of the frame
 * views provided it names. The page's writes read a frame's settings
 * through it (`frameConfigOf`), and the frame views lay the frame out by
 * what it resolves.
 */
import { Result } from "effect";
import { familyDefaultViewOf, familyViewIdOf, type NodeProps } from "@kb/model";
import {
  decodeFrameConfig,
  FRAME_VIEW_FAMILY,
  type FrameViewKey,
  type FrameViewParams,
  paramsFromProps,
  projectsRows,
  type ViewConfig,
} from "@kb/views";
import { logWarn } from "./log";
import type { OutlineNode } from "./types";
import type { SchemaIndex } from "./schema";
import { viewKeyOfNode } from "./view-node";

/**
 * A view frame's configuration (`@kb/views`' `decodeFrameConfig`), with what
 * it had to ignore reported through the ui log seam.
 */
export function getViewConfig(props?: NodeProps): ViewConfig {
  return decodeFrameConfig(props, frameReport);
}

/** Where a frame setting the UI had to ignore goes: the log. */
export function frameReport(warning: string): void {
  logWarn(`[view-config] ${warning}`);
}

/** A frame's view, resolved: which one, and the settings it renders from. */
export interface FrameView {
  readonly key: FrameViewKey;
  readonly params: FrameViewParams;
}

/** A node as the frame-view readers need it: its id and props. */
interface ViewCarrier {
  readonly id: string;
  readonly props: NodeProps;
}

/**
 * The view node a frame shows its children through: the first view node its
 * `sys.f.views` names whose view is a frame view (`familyViewIdOf`, DESIGN.md
 * → View nodes). That is its default unless it names another kind of view
 * first (a snippet, a neighbourhood), which a frame edit never rewrites. Null
 * when it names none.
 *
 * This is the one test of what a frame's view node is, so every reader (the
 * frame's slot, its walk, its toolbar, its writes) agrees: a node that names
 * no view (no `sys.f.view`), or names a view no option node in the graph says
 * is a frame view, is not one, and a frame that names only such nodes has no
 * frame view node.
 *
 * It is read from the schema, the whole graph: how a frame is shown is what
 * its content means, not content an ontology scope chooses, so a frame in a
 * scope keeps a view node that is no member of it.
 */
export function frameViewNodeOf(
  frame: { readonly props: NodeProps } | undefined,
  schema: SchemaIndex,
): OutlineNode | null {
  const id = familyViewIdOf(frame, FRAME_VIEW_FAMILY, (node) => schema.get(node));
  return (id === null ? undefined : schema.get(id)) ?? null;
}

/** The view a frame is shown in by default, of those provided: the one that says so of it (`ViewKey.defaultFor`). */
function frameDefaultOf(
  frameId: string | undefined,
  views: readonly FrameViewKey[],
): FrameViewKey | undefined {
  return views.find((view) => view.defaultFor[frameId ?? ""] !== undefined);
}

/** What a frame's settings are read from: what its view node holds, over what its default view shows it with. */
function frameSettings(
  frame: ViewCarrier | undefined,
  node: ViewCarrier | null,
  views: readonly FrameViewKey[],
): NodeProps {
  return { ...frameDefaultOf(frame?.id, views)?.defaultFor[frame?.id ?? ""], ...node?.props };
}

/** Every setting a frame is shown with, decoded, by the frame views provided. */
export function frameConfigOf(
  frame: ViewCarrier | undefined,
  schema: SchemaIndex,
  views: readonly FrameViewKey[],
): ViewConfig {
  return getViewConfig(frameSettings(frame, frameViewNodeOf(frame, schema), views));
}

/**
 * The view a frame shows its children in, among the frame views provided
 * (`views`, as `ViewPoint` lists them), by the chain a node opens by
 * (DESIGN.md → View nodes): the one its frame view node names
 * ({@link frameViewNodeOf}), the one that is its by default
 * ({@link frameDefaultOf}), the family's, and the list the outline has of
 * itself. One that is not provided, its family switched off, is passed over,
 * so a frame always shows its rows. The settings are the frame's
 * ({@link frameSettings}) whichever view reads them, decoded through that
 * view's params, so it carries exactly those it reads.
 *
 * Null only where no view of rows is provided at all.
 */
export function frameViewOf(
  frame: ViewCarrier | undefined,
  schema: SchemaIndex,
  views: readonly FrameViewKey[],
): FrameView | null {
  return frameViewThrough(
    frame,
    frameViewNodeOf(frame, schema),
    views,
    familyDefaultViewOf(FRAME_VIEW_FAMILY, (id) => schema.get(id)),
  );
}

/** {@link frameViewOf}, given the frame's view node ({@link frameViewNodeOf}) already looked up. */
export function frameViewThrough(
  frame: ViewCarrier | undefined,
  node: ViewCarrier | null,
  views: readonly FrameViewKey[],
  defaultOption: string | null,
): FrameView | null {
  const key =
    viewKeyOfNode(node ?? undefined, views) ??
    frameDefaultOf(frame?.id, views) ??
    views.find((view) => view.option === defaultOption) ??
    views.find((view) => !projectsRows(view));
  if (key === undefined) return null;
  const params = paramsFromProps(
    key,
    frameSettings(frame, node, views),
    frame?.id ?? null,
    frameReport,
  );
  if (Result.isSuccess(params)) return { key, params: params.success };
  // Unreachable while every setting is decoded by the schema the params are made of.
  logWarn(`[view-config] ${key.id} cannot read this frame: ${params.failure}`);
  return null;
}
