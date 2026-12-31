import { createContext, useContext, useSyncExternalStore } from "react";
import { kindsOf } from "@kb/model";
import type { OutlineNode, SchemaIndex } from "@kb/ui-sdk";
import type { PlacementChange } from "./row-layout";

type Changes = readonly PlacementChange[];

/** The change in the hand, for the rows near the screen to follow. */
export function previewIn() {
  let changes: Changes | undefined;
  let rows: ReadonlySet<string | undefined> = new Set();
  const listeners = new Set<() => void>();
  return {
    subscribe: (refresh: () => void) => {
      listeners.add(refresh);
      return () => void listeners.delete(refresh);
    },
    read: (id: string) => (rows.has(id) ? changes : undefined),
    show(next?: Changes, near: typeof rows = rows) {
      changes = next;
      rows = near;
      for (const notify of listeners) notify();
    },
  };
}

export type Preview = ReturnType<typeof previewIn>;

interface Arranging {
  readonly preview: Preview;
  /** The field whose value is arranged, when it is not a row. */
  readonly field: string | undefined;
  /** The tags whose rows change. None means every row does. */
  readonly tags: readonly string[];
}

/** Present while the page is being arranged. */
export const PreviewContext = createContext<Arranging | null>(null);
const idle = () => () => {};

/** Whether arranging leaves the rows of this node as they are. */
export function useSpared(node: OutlineNode | undefined, schema: SchemaIndex) {
  const tags = useContext(PreviewContext)?.tags;
  if (tags === undefined || tags.length === 0) return false;
  const kinds = kindsOf(node, (id) => schema.get(id));
  return !tags.some((tag) => kinds.includes(tag));
}

export function usePreview(id: string) {
  const preview = useContext(PreviewContext)?.preview;
  return useSyncExternalStore(
    preview?.subscribe ?? idle,
    () => preview?.read(id),
    () => undefined,
  );
}
