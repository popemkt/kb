/** The GPU host is present from the first render, including while the scene loads. */
import type { Ref } from "react";

/** Where a GPU scene is: starting, drawing, or unable to start on this machine. */
export type SceneState = "loading" | "ready" | "unavailable";

export function GpuHostElement({
  state,
  ref,
}: {
  readonly state: SceneState;
  readonly ref?: Ref<HTMLDivElement>;
}) {
  return <div ref={ref} className="kb-gpu-backdrop" data-scene-state={state} />;
}
