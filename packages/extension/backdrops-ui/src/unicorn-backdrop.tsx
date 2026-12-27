import { useEffect, useRef } from "react";
import { logWarn, useReducedMotion } from "@kb/ui-sdk";
import { standsStill, stirPage, watchPlayback, type BackdropProps } from "@kb/appearance-kit";
import { drawnInSoftware } from "@kb/scene";
import { TintBackdrop } from "./tint-backdrop";
import {
  createUnicornScene,
  drawOnce,
  followPointer,
  playScene,
  type UnicornScene,
} from "./unicorn-scene";

/**
 * Decorative scene: no hit targets, and it moves only while its playback
 * says so (`watchPlayback`); the runtime counts its time in frames, so a
 * scene paused holds its picture and plays on from it. Its cursor following
 * is held to the page's pointer source (`followPointer`), checked each
 * frame it plays.
 */
function UnicornBackdrop({ opacity, pointer }: Pick<BackdropProps, "opacity" | "pointer">) {
  const host = useRef<HTMLDivElement>(null);
  const reducedMotion = useReducedMotion();

  useEffect(() => {
    const element = host.current;
    if (!element) return undefined;
    const controller = new AbortController();
    let disposed = false;
    let scene: UnicornScene | null = null;
    let frame = 0;
    const play = (playing: boolean) => {
      if (frame !== 0) cancelAnimationFrame(frame);
      frame = 0;
      if (scene === null) return;
      playScene(scene, playing);
      if (playing) follow(scene);
    };
    const follow = (shown: UnicornScene) => {
      followPointer(shown, pointer);
      frame = requestAnimationFrame(() => follow(shown));
    };
    // Who draws the scene is known once the runtime has a context for it.
    let software = false;
    const watch = watchPlayback(element, play, reducedMotion, () => software);
    const onContext = (made: UnicornScene) => {
      software = drawnInSoftware(made.curtain.gl);
      if (standsStill(reducedMotion, software)) drawOnce(made);
    };
    void createUnicornScene(element, controller.signal, onContext)
      .then((ready) => {
        if (disposed) {
          ready.destroy();
          return;
        }
        scene = ready;
        stirPage();
        play(watch.playing());
        element.dataset.sceneState = "ready";
      })
      .catch((error: unknown) => {
        if (disposed) return;
        element.dataset.sceneState = "unavailable";
        logWarn("header backdrop", error);
      });
    return () => {
      disposed = true;
      if (frame !== 0) cancelAnimationFrame(frame);
      // A scene still starting is destroyed once started, in `then` above.
      controller.abort();
      watch.dispose();
      scene?.destroy();
    };
  }, [reducedMotion, pointer]);

  return (
    <div
      ref={host}
      className="kb-unicorn-backdrop"
      style={{ opacity }}
      data-scene-state="loading"
    />
  );
}

/** The unicorn backdrop: the scene over the wash. */
export function UnicornWashBackdrop({ color, opacity, pointer }: BackdropProps) {
  return (
    <>
      <TintBackdrop color={color} opacity={opacity} />
      <UnicornBackdrop opacity={opacity} pointer={pointer} />
    </>
  );
}
