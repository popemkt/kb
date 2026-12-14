/**
 * A row's fields, resolved and opened (DESIGN-UI.md → Field values): the
 * one wiring every surface that draws a node's fields takes, the outline
 * row's and the page head's. The row resolves its fields once — its chrome
 * and its section read that one answer — and owns which of them are opened
 * from a chip, this drawn row's passing state, written nowhere.
 */
import { useCallback, useMemo, useState } from "react";
import {
  resolveVisibleProps,
  useDebugFields,
  useGraphRead,
  type OutlineNode,
  type VisibleProp,
} from "@kb/ui-sdk";
import { useRowOpening } from "./row-opening";

/** What {@link useOpenedFields} hands the section, and the row that owns it. */
export interface OpenedFields {
  readonly opened: ReadonlySet<string>;
  readonly landing: { on: "field" | "chip"; fieldId: string } | null;
  readonly openField: (fieldId: string) => void;
  readonly closeField: (fieldId: string) => boolean;
  readonly landNothing: () => void;
}

/**
 * The fields opened from a chip: this drawn row's passing state, written
 * nowhere. Where the keyboard goes on close depends on where the field's
 * compact affordance stands, and the row owns the state because the
 * section cannot reach what the row draws.
 */
export function useOpenedFields(): OpenedFields {
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  /** Where the keyboard lands once the section redraws: an opened field's value, or a closed one's chip. */
  const [landing, setLanding] = useState<{ on: "field" | "chip"; fieldId: string } | null>(null);

  const openField = useCallback((fieldId: string) => {
    setOpened((ids) => new Set([...ids, fieldId]));
    setLanding({ on: "field", fieldId });
  }, []);

  const closeField = useCallback(
    (fieldId: string) => {
      if (!opened.has(fieldId)) return false;
      setOpened((ids) => new Set([...ids].filter((id) => id !== fieldId)));
      setLanding({ on: "chip", fieldId });
      return true;
    },
    [opened],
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
 * drawn — a reference row draws its target's.
 */
export function useRowFields(
  node: OutlineNode | undefined,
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
  const open = useOpenedFields();
  return { props, ...open };
}
