/**
 * The stretch of the layout sigma frames: what its camera shows whole at
 * ratio 1, and what fitting, focusing and zooming are counted from. It is
 * the graph's own extent, but never less than `LEAST_SPAN`: a disc's size is
 * in the layout's units (`graph-discs`), so a graph of a node or two is
 * drawn at the size nodes have anywhere rather than blown up until a disc
 * fills the frame. While a node is dragged it is held still, or a node
 * dragged outward would rescale the whole view under the pointer.
 *
 * Sigma holds one such box (`setCustomBBox`), and this is all that sets it.
 */
import type Sigma from "sigma";
import type { Extent } from "sigma/types";
import { graphExtent } from "sigma/utils";

/** The least the frame spans, in layout units: about a node with a ring of neighbours round it. */
const LEAST_SPAN = 100;

interface Box {
  x: Extent;
  y: Extent;
}

/** `drawn` widened evenly round its centre until it spans `LEAST_SPAN`; null when it does already. */
export function widened({ x, y }: Box): Box | null {
  const missing = LEAST_SPAN - Math.max(x[1] - x[0], y[1] - y[0]);
  if (missing <= 0) return null;
  const wider = ([from, to]: Extent): Extent => [from - missing / 2, to + missing / 2];
  return { x: wider(x), y: wider(y) };
}

export interface SigmaFrame {
  /** Keep the frame as it is, however the graph moves. */
  readonly hold: () => void;
  readonly release: () => void;
}

export function sigmaFrame(sigma: Sigma): SigmaFrame {
  let held = false;
  const follow = () => {
    const box = widened(graphExtent(sigma.getGraph()));
    // Setting it asks for another render, so a graph framed by its own extent is left alone.
    if (box !== null || sigma.getCustomBBox() !== null) sigma.setCustomBBox(box);
  };
  sigma.on("beforeProcess", () => {
    if (!held) follow();
  });
  return {
    hold: () => {
      held = true;
      sigma.setCustomBBox(sigma.getCustomBBox() ?? sigma.getBBox());
    },
    release: () => {
      if (!held) return;
      held = false;
      follow();
    },
  };
}
