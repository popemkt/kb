/**
 * How big a stage is, and whether that is compact. A stage is the frame a
 * page draws its content in with its chrome floating over it: a canvas's
 * stage, a graph's frame. It is measured itself, never the window, so a
 * phone, held either way, and a side panel's narrow stage are laid out
 * alike.
 *
 * A compact stage is narrower than `COMPACT_WIDTH` (a phone upright, a side
 * panel) or shorter than `COMPACT_HEIGHT` (a phone on its side). What each
 * stage's chrome does there is its own: the canvas's is
 * `canvas-stage-layout.ts`.
 */
import { useEffect, useRef, useState, type RefObject } from "react";

interface StageSize {
  readonly width: number;
  readonly height: number;
}

const COMPACT_WIDTH = 720;
const COMPACT_HEIGHT = 480;

/** Whether a stage of `size` is compact. A stage not yet measured (0 × 0) is not. */
export function compactStage(size: StageSize): boolean {
  if (size.width === 0 && size.height === 0) return false;
  return size.width < COMPACT_WIDTH || size.height < COMPACT_HEIGHT;
}

interface Observed {
  readonly element: HTMLElement;
  readonly observer: ResizeObserver;
}

/**
 * The stage's size on screen, kept current as it resizes. A stage may mount
 * only once what it draws is known, so after each render the observer
 * follows whatever element the ref holds now.
 */
export function useStageSize(stage: RefObject<HTMLElement | null>): StageSize {
  const [size, setSize] = useState<StageSize>({ width: 0, height: 0 });
  const observed = useRef<Observed | null>(null);

  useEffect(() => {
    const element = stage.current;
    if (observed.current?.element === element) return;
    observed.current?.observer.disconnect();
    observed.current = null;
    if (element === null || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      setSize({ width: element.clientWidth, height: element.clientHeight });
    });
    observer.observe(element);
    observed.current = { element, observer };
  });

  useEffect(
    () => () => {
      observed.current?.observer.disconnect();
      observed.current = null;
    },
    [],
  );
  return size;
}
