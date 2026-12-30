import { type ReactElement, type ReactNode, useCallback, useMemo } from "react";
import type { ViewKey } from "@kb/views";
import {
  browserHost,
  deleteOf,
  restoreOf,
  RowActions,
  type Follow,
  lazy,
  LazyPart,
  NodeTextHost,
  type NodeTextHostBinding,
  type NodeTextHostProps,
  type OutlineNode,
  rowState,
  rowText,
  rowTitle,
  schemaOf,
  type SchemaIndex,
  shownNodeId,
  useNodeTextBinding,
} from "@kb/ui-sdk";
import { useRowIngest } from "./ingest";
import { outlineTriggers } from "./outline-triggers";
import { openReferencesOf, opensInPlace } from "./open-references";
import { useOutlineStore } from "./outline.store";
import { RowView } from "./row-view";

/** What a row of Trash offers, which no other row draws. */
const TrashRowAction = lazy(() =>
  import("./trash-row-actions").then((m) => ({ default: m.TrashRowAction })),
);

/** A row in Trash by itself offers the same actions in a list and a table. */
function trashActions(nodeId: string, instanceKey: string | undefined, schema: SchemaIndex) {
  if (instanceKey === undefined || schema.trashRootOf(nodeId) !== nodeId) return null;
  const action = (name: "restore" | "delete", item: { label: string } | null) =>
    item === null ? null : (
      <LazyPart>
        <TrashRowAction
          nodeId={nodeId}
          instanceKey={instanceKey}
          action={name}
          label={item.label}
        />
      </LazyPart>
    );
  return {
    restore: action("restore", restoreOf([nodeId], schema)),
    delete: action("delete", deleteOf([nodeId], schema)),
  };
}

/** The text host's `display`: the row's text, placed by the row view `view`. */
function drawnAs(view: ViewKey<unknown>, nodeId: string, markdown: string) {
  return (text: ReactElement) => (
    <RowView view={view} nodeId={nodeId} markdown={markdown} text={text} />
  );
}

/**
 * Outline surface binding of the shared node text host.
 *
 * It owns the row's text channel, so no surface can wire it differently: the
 * text edited is `rowText`, the text drawn at rest `rowTitle` (the node's
 * title where its tag builds one, DESIGN-UI.md → Titles from fields), and
 * every write — typing, the text's triggers (`outlineTriggers`), what a
 * paste or a drop makes (`useRowIngest`) — goes to `shownNodeId`, the node
 * that text belongs to. For an
 * ordinary row that is the row itself; for a contextual reference it is the
 * target, which is what makes a reference edit the original in place. The
 * tag chips are the shown node's too (the surface passes `shownNode(…).tags`),
 * so removing one removes it from the node it is drawn on. Where the shown
 * node's tag names a row view (`useRowPlan`), the text is drawn inside it
 * while no one edits the row. A follow that shows in place (Alt-click)
 * opens the reference under the row, or closes it, where the row opens
 * references in place (`open-references`). A row that is in Trash by itself
 * ends in what can be done with it (DESIGN-UI.md → Trash).
 */
export function NodeContent({
  node,
  ...props
}: Omit<
  NodeTextHostProps,
  | keyof NodeTextHostBinding
  | "nodeId"
  | "content"
  | "state"
  | "onChange"
  | "writeText"
  | "readText"
  | "ingest"
  | "onRemoveTag"
  | "renderLine"
> & {
  /** The row's node, as the surface renders it (a projection may pass its own map). */
  node: OutlineNode;
  /** The view the shown node's row is drawn as, if its tag names one this page draws. */
  rowView?: ViewKey<unknown> | null;
  /** Place any Trash actions alongside this surface’s other controls. */
  renderLine?: (
    pieces: Parameters<NonNullable<NodeTextHostProps["renderLine"]>>[0] & {
      trash: ReturnType<typeof trashActions>;
    },
  ) => ReactNode;
}) {
  const binding = useNodeTextBinding(props.instanceKey);
  const { rowView, renderLine, ...hostProps } = props;
  const content = rowText(node, binding.schema);
  const textNodeId = shownNodeId(node);
  const ingest = useRowIngest(textNodeId, content);
  // What the row edits, as the graph holds it now: a reference row's is its target's.
  const readText = useCallback(
    () => schemaOf(browserHost().graph.state()).get(textNodeId)?.text ?? null,
    [textNodeId],
  );
  const { instanceKey } = props;
  const { schema, onFollow } = binding;
  const triggers = useMemo(
    () => outlineTriggers(node.id, textNodeId, instanceKey, schema),
    [node.id, textNodeId, instanceKey, schema],
  );
  const inPlace = instanceKey !== undefined && opensInPlace(instanceKey);
  const references = useOutlineStore((s) => s.openReferences);
  const open = useMemo(
    () => new Set(inPlace ? openReferencesOf(references, textNodeId, content) : []),
    [inPlace, references, textNodeId, content],
  );
  const follow = useCallback<Follow>(
    (target, how) => {
      if (how === "in-place" && inPlace && target.kind === "node") {
        useOutlineStore.getState().toggleReference(textNodeId, target.id);
      } else onFollow(target, how);
    },
    [inPlace, textNodeId, onFollow],
  );
  const trash = trashActions(node.id, instanceKey, schema);
  const text = (
    <NodeTextHost
      {...hostProps}
      renderLine={renderLine && ((pieces) => renderLine({ ...pieces, trash }))}
      {...binding}
      nodeId={node.id}
      content={content}
      shown={rowTitle(node, binding.schema)}
      state={rowState(node, binding.schema)}
      display={
        rowView === undefined || rowView === null
          ? undefined
          : drawnAs(rowView, textNodeId, content)
      }
      onChange={(next) => {
        if (next !== content) void browserHost().writes.updateNodeContent(textNodeId, next);
      }}
      writeText={(next, over, writes) => writes.setNodeText(textNodeId, next, over)}
      readText={readText}
      ingest={ingest}
      triggers={triggers}
      onFollow={follow}
      openReferences={open}
      onRemoveTag={(tagId) => {
        void browserHost().writes.removeTag(textNodeId, tagId);
      }}
    />
  );
  return (
    <>
      {text}
      {renderLine === undefined && trash !== null && (
        <RowActions touch="focus">
          {trash.restore}
          {trash.delete}
        </RowActions>
      )}
    </>
  );
}
