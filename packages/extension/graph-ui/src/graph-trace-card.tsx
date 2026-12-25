import type { ReactNode } from "react";
import { counted } from "@kb/graph";
import type { LensNode } from "./graph-lens";
import type { GraphTrace, GraphTraceAnswer } from "./graph-trace";

interface GraphTraceCardProps {
  trace: GraphTrace;
  answer: GraphTraceAnswer | null;
  nodes: LensNode[];
  /** Save the trace as a perspective named `name`; absent where the renderer cannot hold one. */
  onSave?: (name: string) => void;
  saving?: boolean;
  /** Draw what joins the two, where the graph does not; absent where it cannot be asked to. */
  onDraw?: () => void;
  /** The node selected while the end is still to be picked, by a search that went to it, and picking it. */
  landed?: string | null;
  onTraceTo?: (id: string) => void;
  onClose: () => void;
}

const labelOf = (nodes: LensNode[], id: string | null) =>
  nodes.find((n) => n.id === id)?.label ?? "Untitled";

/**
 * The trace's card, in the selection card's place: while picking, what to
 * do next; once both ends are chosen, each path with its hops explained,
 * and saving it as a perspective. Paths the graph does not draw are said to
 * be so, with what joins them, and drawing it.
 */
export function GraphTraceCard({
  trace,
  answer,
  nodes,
  onSave,
  saving,
  onDraw,
  landed = null,
  onTraceTo,
  onClose,
}: GraphTraceCardProps) {
  const title =
    trace.to === null
      ? `Trace from ${labelOf(nodes, trace.from)}`
      : `${labelOf(nodes, trace.from)} → ${labelOf(nodes, trace.to)}`;
  return (
    <div
      className="kb-surface-enter absolute bottom-4 right-4 z-30 flex max-h-[60%] max-w-sm flex-col gap-2 rounded-lg border border-border bg-popover/95 p-3 shadow-overlay backdrop-blur-sm"
      data-testid="graph-trace-card"
    >
      <div className="flex items-start justify-between gap-2">
        <span className="text-ui font-semibold leading-tight text-foreground/90">{title}</span>
        <button
          type="button"
          className="shrink-0 text-label text-foreground/40 hover:text-foreground/70"
          onClick={onClose}
          aria-label="Close trace"
        >
          ✕
        </button>
      </div>
      {trace.to === null ? (
        landed !== null && landed !== trace.from && onTraceTo ? (
          <>
            <span className="text-label text-foreground/70">{labelOf(nodes, landed)}</span>
            <CardAction onClick={() => onTraceTo(landed)}>Trace to this</CardAction>
          </>
        ) : (
          <span className="text-label text-foreground/50">
            Pick the node to trace to.
            <span className="pointer-coarse:hidden"> Esc cancels.</span>
          </span>
        )
      ) : answer === null ? null : answer.paths.length === 0 ? (
        <span className="text-label text-foreground/50">{answer.reason?.message}</span>
      ) : (
        <TracedPaths answer={answer} />
      )}
      {answer === null || answer.paths.length === 0 ? null : answer.undrawn === null ? (
        onSave && (
          <CardAction disabled={saving} onClick={() => onSave(title)}>
            {saving === true ? "Saving…" : "Save as perspective"}
          </CardAction>
        )
      ) : onDraw && answer.undrawn.kinds.length > 0 ? (
        <CardAction onClick={onDraw}>Draw it</CardAction>
      ) : null}
    </div>
  );
}

/**
 * The paths found, each hop a sentence, under whose they are where the graph
 * draws none of them. A long answer scrolls here, and the card's action stays
 * in reach.
 */
function TracedPaths({ answer }: { answer: GraphTraceAnswer }) {
  return (
    <div className="flex min-h-0 flex-col gap-2 overflow-y-auto">
      {answer.undrawn === null ? null : (
        <span className="text-label text-foreground/70">
          Not joined by what this graph draws.{" "}
          {answer.undrawn.by.length === 0
            ? "Joined through nodes it leaves out:"
            : `Joined by ${answer.undrawn.by.join(" and ")}:`}
        </span>
      )}
      <ol className="flex flex-col gap-1.5" aria-label="Paths">
        {answer.paths.map((path, i) => (
          <li key={path.nodes.join(" ")} className="flex flex-col gap-0.5">
            <span className="text-caption font-medium text-foreground/40">
              Path {i + 1} · {counted(path.hops.length, "hop")}
            </span>
            {path.hops.map((hop) => (
              <span key={`${hop.from}>${hop.to}`} className="text-label text-foreground/70">
                {hop.sentence}
              </span>
            ))}
          </li>
        ))}
      </ol>
      {answer.warnings.map((warning) => (
        <span key={warning} className="text-caption text-warning">
          {warning}
        </span>
      ))}
    </div>
  );
}

function CardAction({
  disabled,
  onClick,
  children,
}: {
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <div className="flex gap-2 pt-0.5">
      <button
        type="button"
        className="rounded-md bg-foreground/[0.06] px-2.5 py-1 text-label font-medium text-foreground/70 transition-colors hover:bg-foreground/[0.1] hover:text-foreground/90 disabled:opacity-50"
        disabled={disabled}
        onClick={onClick}
      >
        {children}
      </button>
    </div>
  );
}
