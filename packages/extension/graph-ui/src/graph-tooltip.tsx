import { counted } from "@kb/graph";
import { hoverCardPlace, type GraphHover } from "./graph-hover";
import type { LensNode } from "./graph-lens";

/** The hover card every canvas renderer shows beside a node: its label and its degree, never in the way of input. */
export function GraphTooltip({ node, at }: { readonly node: LensNode; readonly at: GraphHover }) {
  return (
    <div
      className="pointer-events-none absolute z-40 whitespace-normal break-words rounded-md border border-border bg-popover px-3 py-2 text-meta leading-4 text-foreground shadow-floating"
      style={hoverCardPlace(at)}
      data-testid="graph-hover-card"
    >
      {node.label}
      <div className="mt-1 text-faint-foreground">{counted(node.degree, "connection")}</div>
    </div>
  );
}
