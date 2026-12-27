/**
 * The scene host: the one interface every real-time 3D view meets, and the
 * one mechanism that keeps a mounted scene in step with the element it draws
 * into (Lab principle P4). A lab study and the 3D graph are two
 * implementations of `SceneHandle`; each surface wraps `attachScene` in its
 * own thin React host, and nothing here knows React (D-8).
 *
 * `attachScene` owns what every host must get right the same way:
 *
 * - a scene that finishes mounting after its element has gone is disposed at
 *   once, so an in-flight mount never leaks a renderer;
 * - the scene is sized to its element on arrival and on every resize;
 * - it runs only while its watch says it may: while the tab is visible (P3: a
 *   hidden tab draws nothing), or for the reasons a surface watches its own
 *   element for (`WatchRunning`);
 * - detaching disposes it: every GPU resource, loop, worker and listener.
 *
 * `host.test.ts` proves these over a stand-in scene; what a scene promises
 * through its handle is proved over every registered scene by one contract
 * suite, `scene-contract.test.ts`.
 */
import type { SceneBackend } from "./backend";

/** A mounted scene, as a host drives it. */
export interface SceneHandle {
  readonly backend: SceneBackend;
  /** CSS pixels; the stage clamps the device pixel ratio itself. */
  resize(width: number, height: number): void;
  /** Off while it may not run (`WatchRunning`): no frames are drawn. */
  setRunning(running: boolean): void;
  /** Under reduced motion no animation loop runs (M7). */
  setReducedMotion(reduced: boolean): void;
  /** Release every GPU resource, loop, worker and listener the scene took. */
  dispose(): void;
}

export interface SceneEvents<H extends SceneHandle> {
  /** The scene is mounted, sized and running (while visible). */
  readonly onReady: (handle: H) => void;
  /** The scene could not start; nothing of it is left live. */
  readonly onError: (error: Error) => void;
}

/**
 * Watch `el` for the reasons its scene may not run: `playing` answers now, and
 * `onChange` hears the answer when it changes, until disposed.
 */
export type WatchRunning = (
  el: HTMLElement,
  onChange: (running: boolean) => void,
) => { readonly playing: () => boolean; readonly dispose: () => void };

function visible(): boolean {
  return document.visibilityState !== "hidden";
}

/** A scene runs while its tab is visible. */
const watchTab: WatchRunning = (_el, onChange) => {
  const tell = () => onChange(visible());
  document.addEventListener("visibilitychange", tell);
  return {
    playing: visible,
    dispose: () => document.removeEventListener("visibilitychange", tell),
  };
};

/**
 * Keep the scene `pending` is mounting into `el` in step with it until the
 * returned detach is called; detaching disposes the scene, or the scene that
 * arrives later. It runs while `watch` says it may.
 */
export function attachScene<H extends SceneHandle>(
  el: HTMLElement,
  pending: Promise<H>,
  events: SceneEvents<H>,
  watch: WatchRunning = watchTab,
): () => void {
  let gone = false;
  let mounted: H | null = null;
  const running = watch(el, (may) => mounted?.setRunning(may));
  pending
    .then((handle) => {
      if (gone) {
        handle.dispose();
        return undefined;
      }
      mounted = handle;
      handle.resize(el.clientWidth, el.clientHeight);
      handle.setRunning(running.playing());
      events.onReady(handle);
      return undefined;
    })
    .catch((error: unknown) => {
      if (!gone) events.onError(error instanceof Error ? error : new Error(String(error)));
    });
  const resize = new ResizeObserver(() => mounted?.resize(el.clientWidth, el.clientHeight));
  resize.observe(el);
  return () => {
    gone = true;
    resize.disconnect();
    running.dispose();
    mounted?.dispose();
    mounted = null;
  };
}
