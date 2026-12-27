import { useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { isScaffolding } from "@kb/model";
import {
  nodeCandidates,
  PickerList,
  pickerRows,
  useNodes,
  useDismiss,
  usePickerKeys,
  useVisibleFrame,
} from "@kb/ui-sdk";

interface NodePickerProps {
  onPick: (nodeId: string) => void;
  onClose: () => void;
}

/**
 * "Add existing node" to a canvas: a modal around the one node picker
 * (lib/picker). Only the candidate set is the canvas's own.
 */
export function NodePicker({ onPick, onClose }: NodePickerProps) {
  const nodes = useNodes();
  const [q, setQ] = useState("");
  const sheet = useRef<HTMLDivElement>(null);
  const frame = useVisibleFrame();

  // DISPLAY: a free-form canvas card picker offers content, a tag as any
  // node, not the store's scaffolding. Nothing here decides validity.
  const candidates = useMemo(
    () =>
      nodeCandidates(nodes, {
        exclude: (id) => {
          const node = nodes.get(id);
          return node === undefined || isScaffolding(node);
        },
      }),
    [nodes],
  );
  const rows = useMemo(() => pickerRows(candidates, { query: q, limit: 40 }), [candidates, q]);

  const keys = usePickerKeys({
    rows,
    query: q,
    onPick: (row) => {
      if (row?.kind === "item") onPick(row.id);
    },
  });

  // The whole sheet is the picker's: its backdrop takes a press without closing
  // it, and covers the button that opened it, so nothing toggles it.
  useDismiss(true, { inside: [sheet], trigger: null }, onClose);

  return createPortal(
    <div
      ref={sheet}
      className="kb-scrim fixed z-50 flex items-start justify-center bg-background/60 pt-[15vh] pb-2 backdrop-blur-[1px]"
      style={frame}
    >
      <div className="flex max-h-full w-full max-w-md flex-col rounded-lg border border-border bg-popover shadow-overlay">
        <input
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            keys.handleKeyDown(e);
          }}
          placeholder="Add existing node…"
          className="w-full border-b border-border bg-transparent px-3 py-2.5 text-ui outline-none"
        />
        <PickerList
          placement="inline"
          rows={rows}
          activeIndex={keys.activeIndex}
          onHover={keys.setActiveIndex}
          onPick={(row) => {
            if (row.kind === "item") onPick(row.id);
          }}
          emptyText="No nodes"
          aria-label="Nodes"
        />
      </div>
    </div>,
    document.body,
  );
}
