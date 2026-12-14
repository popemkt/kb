/**
 * A row's fields, resolved and opened (DESIGN-UI.md → Field values): the
 * one wiring every surface that draws a node's fields takes, the outline
 * row's and the page head's. The row owns the open state because it draws
 * both places a field's compact affordance stands — the section the chips
 * stand in, and the node's own line the inline values stand on — so the
 * section cannot reach the line, and the line cannot reach the section.
 */
import { useCallback, useMemo, useState } from "react";
import {
  resolveVisibleProps,
  useDebugFields,
  useGraphRead,
  type OutlineNode,
  type VisibleProp,
} from "@kb/ui-sdk";
import { backToRow } from "./back-to-row";
import { useRowOpening } from "./row-opening";

/** What {@link useOpenedFields} hands the section, and the row that owns it. */
export interface OpenedFields {
  readonly opened: ReadonlyMap<string, "chip" | "inline">;
  readonly landing: { on: "field" | "chip"; fieldId: string } | null;
  readonly openField: (fieldId: string, from: "chip" | "inline") => void;
  readonly closeField: (fieldId: string) => boolean;
  readonly landNothing: () => void;
}

/**
 * The fields opened from a chip or an inline value, each with where it came
 * from: this drawn row's passing state, written nowhere. Where the keyboard
 * goes on close depends on where the field's compact affordance stands — a
 * chip in the section, or the node's own line, which is the row.
 */
export function useOpenedFields(nodeId: string, instanceKey: string): OpenedFields {
  const [opened, setOpened] = useState<ReadonlyMap<string, "chip" | "inline">>(() => new Map());
  /** Where the keyboard lands once the section redraws: an opened field's value, or a closed one's chip. */
  const [landing, setLanding] = useState<{ on: "field" | "chip"; fieldId: string } | null>(null);

  const openField = useCallback((fieldId: string, from: "chip" | "inline") => {
    setOpened((ids) => new Map([...ids, [fieldId, from]]));
    setLanding({ on: "field", fieldId });
  }, []);

  const closeField = useCallback(
    (fieldId: string) => {
      const from = opened.get(fieldId);
      if (from === undefined) return false;
      setOpened((ids) => {
        const next = new Map(ids);
        next.delete(fieldId);
        return next;
      });
      // Back into the chip it came from, or back to the row, which is where
      // an inline value stood (its value may be gone, taken out while open).
      if (from === "inline") backToRow(document.activeElement, nodeId, instanceKey);
      else setLanding({ on: "chip", fieldId });
      return true;
    },
    [opened, nodeId, instanceKey],
  );

  return {
    opened,
    landing,
    openField,
    closeField,
    landNothing: () => setLanding(null),
  };
}

/**
 * A node's fields, resolved and opened: `node` is the node whose fields are
 * drawn — a reference row draws its target's — and `nodeId` with
 * `instanceKey` name the row the keyboard returns to, the row's own.
 */
export function useRowFields(
  node: OutlineNode | undefined,
  nodeId: string,
  instanceKey: string,
): { props: VisibleProp[] } & OpenedFields {
  const schema = useGraphRead().schema;
  const showDebugFields = useDebugFields(node?.id ?? "");
  const revealed = useRowOpening(node)?.revealed;
  // One resolution of the node's fields, per row: keyed by the node's
  // identity — which the outline holds content-stable ("a row keeps its
  // object for as long as what it shows does", outline.store.ts) — the
  // schema and the two options, so a row's re-render does not re-run it.
  const props = useMemo(
    () =>
      node === undefined ? [] : resolveVisibleProps(node, schema, { showDebugFields, revealed }),
    [node, schema, showDebugFields, revealed],
  );
  const open = useOpenedFields(nodeId, instanceKey);
  return { props, ...open };
}
