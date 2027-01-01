/** What stands behind everything: the open sky, and the sea of cloud it all hangs over; toward the page it is the page. */
import type { Mesh } from "three/webgpu";
import { Fn, screenUV, smoothstep } from "three/tsl";
import { screenFill } from "@kb/scene-gpu";
import type { Show } from "../open-sky/easel";
import { lookOf } from "../open-sky/open-sky";
import type { Setting } from "./air";

export function below({ u, sky }: Setting, show: Show): Mesh {
  const way = lookOf();
  return screenFill(
    Fn(() => {
      const shown = sky.toward(way.normalize(), u.hour, u.pixel);
      return show(shown, smoothstep(0.84, 1, screenUV.y)).rgb;
    })(),
  );
}
