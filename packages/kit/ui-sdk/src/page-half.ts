/**
 * What a repository extension's page half reads of the graph and calls
 * (DESIGN-UI.md → Extension UI halves): the hooks and the call
 * `kb-ext-sdk/page` serves it, projections of the ones the shell's own
 * halves use (`useNode`, `useQueryRows`, `BrowserHost.invoke`), narrowed to
 * what an author needs and can be held to (`page-surface.ts`). They read
 * the store the page runs on, live, and call through the page's one invoke
 * path, as the person whose page it is.
 */
import { createElement, useContext, useMemo, useSyncExternalStore, type ReactNode } from "react";
import { PAGE_WIRE, availableIn, type ActionReceipt } from "@kb/contracts";
import { nodePath } from "@kb/views";
import { TagChipGroup } from "./components/tag-chip";
import { browserHost } from "./host";
import { useNode, useQueryRows, type QueryNodeRows } from "./hooks";
import { OpenNodeContext } from "./lib/follow";
import { usePane } from "./lib/pane";
import type { OutlineNode, PropValue } from "./lib/types";

/** A node as a page half reads it: what it says, where it sits, its tags and its fields' values, by id. */
export interface PageNode {
  readonly id: string;
  readonly text: string;
  /** The node it is a child of; null for one at the top. */
  readonly parent: string | null;
  readonly children: readonly string[];
  /** Its tags' node ids. */
  readonly tags: readonly string[];
  /** Its fields' values, by the field's node id. */
  readonly props: Readonly<Record<string, readonly PropValue[]>>;
}

function pageNodeOf(node: OutlineNode): PageNode {
  return {
    id: node.id,
    text: node.text,
    parent: node.parentId,
    children: node.children,
    tags: node.tags.map((tag) => tag.id),
    props: node.props,
  };
}

/** The node `id` of the live graph, re-read as it changes; undefined for no id or no such node. */
export function usePageNode(id: string | undefined): PageNode | undefined {
  const node = useNode(id);
  return useMemo(() => (node === undefined ? undefined : pageNodeOf(node)), [node]);
}

/**
 * The rows the Datalog query `edn` answers over the live graph, kept live
 * while mounted: null rows and no error while unanswered. Name nodes by id
 * in it (`[?t :node/id "<id>"]`), never by text.
 */
export function useQuery(edn: string | null): QueryNodeRows {
  return useQueryRows(edn);
}

/**
 * Invoke the action `id` with `input` through the page's one invoke path,
 * as the person whose page it is, under the guards every call meets: its
 * receipt, a refusal being a failed one.
 */
export function invokeAction(
  id: string,
  input: Readonly<Record<string, unknown>> = {},
): Promise<ActionReceipt> {
  return browserHost().invoke(id, input);
}

/**
 * Whether the action `id` is available to the person's calls from this
 * page (`availableIn`, over what the server's manifest lists for them),
 * read again when the server composes anew; null while no server has
 * answered.
 * An available action may still refuse a call.
 */
export function useActionAvailable(id: string): boolean | null {
  const host = browserHost();
  const read = () => {
    const actions = host.actions();
    return actions === null ? null : availableIn(actions, id, PAGE_WIRE, "write");
  };
  return useSyncExternalStore(host.subscribeManifest, read, read);
}

/** What {@link NodeTags} draws: one node's own tag pills, by its id. */
export interface NodeTagsProps {
  readonly nodeId: string;
}

/**
 * Draw a node's own tags with kb's shared tag pill (`TagChipGroup`): click
 * follows inside the current pane through kb's follow path, Shift opens beside,
 * ⌘/Ctrl reveals, removal is gated by kb's locks, virtuality and system-write
 * rules, and a tag's default-view action is omitted when this pane's own page
 * already shows that view for the node. Returns null when the node is absent or
 * has no tags.
 */
export function NodeTags({ nodeId }: NodeTagsProps): ReactNode {
  const node = useNode(nodeId);
  const outerOpen = useContext(OpenNodeContext);
  const pane = usePane();
  const open = useMemo(
    () => outerOpen ?? ((id: string) => browserHost().navigatePane(pane, nodePath(id))),
    [outerOpen, pane],
  );
  if (node === undefined) return null;
  return createElement(
    OpenNodeContext.Provider,
    { value: open },
    createElement(TagChipGroup, { node }),
  );
}
