/**
 * The hovered node, as every canvas renderer reports it and its card is
 * placed by it (DESIGN-UI.md → Graph → Hover): where its disc is drawn now,
 * and where a card stands beside it.
 */
import type { CSSProperties } from "react";

/** A hovered node as it is drawn, in host-relative CSS pixels: its disc's middle and radius, and the host's size. */
export interface GraphHover {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly radius: number;
  readonly host: { readonly width: number; readonly height: number };
}

const near = (a: number, b: number): boolean => Math.abs(a - b) < 0.5;

function sameHover(a: GraphHover | null, b: GraphHover | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.id === b.id &&
    near(a.x, b.x) &&
    near(a.y, b.y) &&
    near(a.radius, b.radius) &&
    near(a.host.width, b.host.width) &&
    near(a.host.height, b.host.height)
  );
}

/**
 * `report`, told only of what the eye would see change. A renderer may then
 * say where the hovered node is on every frame it draws, so the card stays
 * beside a node that swells, moves or is zoomed.
 */
export function hoverReport(
  report: (hover: GraphHover | null) => void,
): (hover: GraphHover | null) => void {
  let last: GraphHover | null = null;
  return (hover) => {
    if (sameHover(last, hover)) return;
    last = hover;
    report(hover);
  };
}

/** CSS px between the node's disc and its card, between the card and the host's edge, the least width a card keeps, and how far its near corner stands past the disc's middle. */
const GAP = 10;
const EDGE = 8;
const LEAST = 120;
const RISE = 26;

/**
 * Where a hovered node's card stands: beside the node's disc and clear of
 * it, on the side with more room, and inside the host. A corner of the card
 * is placed, never its far side, so its own size need not be known.
 */
export function hoverCardPlace({ x, y, radius, host }: Omit<GraphHover, "id">): CSSProperties {
  const right = x < host.width / 2;
  const room = (right ? host.width - x : x) - EDGE;
  const clear = Math.max(0, Math.min(radius + GAP, room - LEAST));
  return {
    ...(right ? { left: x + clear } : { right: host.width - x + clear }),
    ...(y < host.height / 2
      ? { top: Math.max(EDGE, y - RISE) }
      : { bottom: Math.max(EDGE, host.height - y - RISE) }),
    maxWidth: `min(18rem, ${room - clear}px)`,
  };
}
