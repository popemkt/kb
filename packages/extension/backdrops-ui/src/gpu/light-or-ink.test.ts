/** A scene that is light on a dark page and ink on a light one meets each as it should (`lightOrInk`). */
import { expect, it } from "vitest";
import { lightOrInk } from "./gpu-scene";

function toldBy(dark: boolean) {
  const told: Record<string, unknown> = {};
  const stage = {
    setBloom: (strength: number) => {
      told["bloom"] = strength;
    },
    setFadeSpace: (space: string) => {
      told["fade"] = space;
    },
  };
  lightOrInk(stage, { dark }, 0.32);
  return told;
}

it("blooms and fades as light on a dark page", () => {
  expect(toldBy(true)).toEqual({ bloom: 0.32, fade: "linear" });
});

it("fades as ink on a light page, and never blooms the white about it", () => {
  expect(toldBy(false)).toEqual({ bloom: 0, fade: "display" });
});
