import type { ReactNode } from "react";
import { counted } from "@kb/graph";
import { keyHint, RefName } from "@kb/ui-sdk";
import type { LensNode } from "./graph-lens";

interface GraphSelectionCardProps {
  nodeId: string;
  nodes: LensNode[];
  /** How many connections the store holds of the node; absent, as many as are drawn. */
  connections?: number;
  onOpen: (id: string) => void;
  onClose: () => void;
  onFocus?: () => void;
  /** Hide Focus when the active renderer cannot focus. */
  canFocus?: boolean;
  /** Begin a trace from this node; absent where the renderer cannot trace. */
  onTrace?: () => void;
  /** What else the card lists of this node (its related nodes). */
  related?: ReactNode;
}

/** Floating selection card shared across renderers (click selects; Open navigates). */
export function GraphSelectionCard({
  nodeId,
  nodes,
  connections,
  onOpen,
  onClose,
  onFocus,
  canFocus = true,
  onTrace,
  related,
}: GraphSelectionCardProps) {
  const meta = nodes.find((n) => n.id === nodeId);
  if (!meta) return null;
  const held = Math.max(connections ?? 0, meta.degree);

  return (
    <div
      className="kb-surface-enter absolute bottom-4 right-4 z-30 flex max-w-xs flex-col gap-1.5 rounded-lg border border-border bg-popover p-3 shadow-overlay"
      data-testid="graph-selection-card"
    >
      <div className="flex items-start justify-between gap-2">
        <span className="text-ui font-semibold leading-tight text-foreground">{meta.label}</span>
        <button
          type="button"
          className="shrink-0 text-label text-mark-foreground hover:text-muted-foreground"
          onClick={onClose}
          aria-label="Close"
        >
          ✕
        </button>
      </div>
      {meta.tags.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {meta.tags.slice(0, 5).map((tag) => (
            <RefName
              key={tag.id}
              className="rounded-xs bg-foreground/[0.06] px-1.5 py-0.5 text-caption text-faint-foreground"
              name={tag.name}
              state={tag.state}
            />
          ))}
        </div>
      )}
      <span className="text-label text-faint-foreground">
        {counted(held, "connection")}
        {held > meta.degree ? ` · ${meta.degree} drawn here` : ""}
      </span>
      <div className="flex gap-2 pt-0.5">
        <button
          type="button"
          className="rounded-md bg-foreground/[0.06] px-2.5 py-1 text-label font-medium text-muted-foreground transition-colors hover:bg-foreground/[0.1] hover:text-foreground"
          onClick={() => onOpen(nodeId)}
        >
          Open
        </button>
        {canFocus && onFocus ? (
          <button
            type="button"
            className="rounded-md px-2.5 py-1 text-label font-medium text-faint-foreground transition-colors hover:bg-foreground/[0.06] hover:text-muted-foreground"
            aria-keyshortcuts="f"
            onClick={onFocus}
          >
            Focus<span className="pointer-coarse:hidden"> (f)</span>
          </button>
        ) : null}
        {onTrace ? (
          <button
            type="button"
            className="rounded-md px-2.5 py-1 text-label font-medium text-faint-foreground transition-colors hover:bg-foreground/[0.06] hover:text-muted-foreground"
            title={`Trace the paths to another node (or ${keyHint({ shift: true }, "click")} it)`}
            onClick={onTrace}
          >
            Trace to…
          </button>
        ) : null}
      </div>
      {related}
    </div>
  );
}
