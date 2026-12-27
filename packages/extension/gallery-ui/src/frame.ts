/**
 * What a workflow works on, from the page that hosts it (DESIGN-UI.md →
 * The gallery): the library read from the replica, the nodes, the online
 * sources, where saves go, and what the page's services offer now (the
 * composer's model, the moodboard). It travels in context, never in a
 * workflow's params, as a graph renderer's frame does; a workflow drawn
 * outside the composer says there is nothing to work on.
 */
import { createContext, useContext } from "react";
import {
  GALLERY_IDS,
  imageSourcesOf,
  libraryOf,
  type GraphNode,
  type ImageSource,
  type Library,
} from "@kb/gallery";
import { liveRows, type Board, type NodeMap } from "@kb/ui-sdk";
import type { ComposerModel } from "./model";

/** What a workflow reads of the graph. */
interface GraphFrame {
  /** Every node but those in Trash: what a workflow lists nodes of. */
  readonly listed: readonly GraphNode[];
  readonly library: Library;
  readonly node: (id: string) => GraphNode | undefined;
  readonly sources: readonly ImageSource[];
  /** Where saved visuals and looks go: the gallery's `save into` setting, or nowhere chosen. */
  readonly saveInto: string | null;
}

export interface ComposerFrame extends GraphFrame {
  /** The person's model, while a family provides one. */
  readonly model: ComposerModel | null;
  /** The board a look's moodboard is drawn on, while a family provides one. */
  readonly board: Board | null;
  /** Open another workflow, starting from `from` when given. */
  readonly open: (workflow: string, from?: string) => void;
}

const SAVE_INTO = "sys.extension.gallery";

/** What a workflow reads of the graph `nodes`. */
export function graphFrameOf(nodes: NodeMap): GraphFrame {
  const listed = liveRows(nodes);
  const saveInto = nodes.get(SAVE_INTO)?.props[GALLERY_IDS.saveIntoField];
  return {
    listed,
    library: libraryOf(listed),
    node: (id) => nodes.get(id),
    sources: imageSourcesOf(listed),
    saveInto: saveInto?.find((value) => value.t === "ref")?.v ?? null,
  };
}

export const ComposerFrameContext = createContext<ComposerFrame | null>(null);

/** The composer around a workflow, or null outside one. */
export function useComposer(): ComposerFrame | null {
  return useContext(ComposerFrameContext);
}
