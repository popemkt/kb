import { type ReactElement, useCallback, useMemo } from "react";
import type { ViewKey } from "@kb/views";
import {
  browserHost,
  type Follow,
  NodeTextHost,
  type NodeTextHostBinding,
  type NodeTextHostProps,
  type OutlineNode,
  rowText,
  rowTitle,
  schemaOf,
  shownNodeId,
  useNodeTextBinding,
} from "@kb/ui-sdk";
import { useRowIngest } from "./ingest";
import { outlineTriggers } from "./outline-triggers";
import { openReferencesOf, opensInPlace } from "./open-references";
import { useOutlineStore } from "./outline.store";
import { RowView } from "./row-view";
import { InlineFieldValues, type InlineField } from "./inline-field-values";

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
 * node's tag names a row view (`useRowView`), the text is drawn inside it
 * while no one edits the row. A follow that shows in place (Alt-click)
 * opens the reference under the row, or closes it, where the row opens
 * references in place (`open-references`).
 */
export function NodeContent({
  node,
  ...props
}: Omit<
  NodeTextHostProps,
  | keyof NodeTextHostBinding
  | "nodeId"
  | "content"
  | "onChange"
  | "writeText"
  | "readText"
  | "ingest"
  | "onRemoveTag"
> & {
  /** The row's node, as the surface renders it (a projection may pass its own map). */
  node: OutlineNode;
  /** The view the shown node's row is drawn as, if its tag names one this page draws. */
  rowView?: ViewKey<unknown> | null;
  /**
   * The fields drawn on the node's own line (form inline), resolved by the
   * row; none while a row view owns the line or the row is edited.
   */
  inlineFields?: readonly InlineField[];
  /** Open an inline value's field as a row among the rows, as a chip's press does. */
  onOpenField?: (fieldId: string) => void;
}) {
  const { rowView, inlineFields = [], onOpenField, ...hostProps } = props;
  const binding = useNodeTextBinding(props.instanceKey);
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
  return (
    <NodeTextHost
      {...hostProps}
      {...binding}
      nodeId={node.id}
      content={content}
      shown={rowTitle(node, binding.schema)}
      afterText={
        inlineFields.length === 0 || onOpenField === undefined ? undefined : (
          <InlineFieldValues fields={inlineFields} schema={binding.schema} onOpen={onOpenField} />
        )
      }
      display={
        rowView === undefined || rowView === null
          ? undefined
          : drawnAs(rowView, textNodeId, content)
      }
      onChange={(next) => {
        if (next !== content) void browserHost().writes.updateNodeContent(textNodeId, next);
      }}
      writeText={(next, writes) => writes.setNodeText(textNodeId, next)}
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
}
