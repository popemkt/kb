/**
 * The scene contract (`sceneContract`, `@kb/ui-test-kit`) over the Arena's
 * scene, which mounts beside the shared GPU host and is held to the same
 * promises as the backdrops that mount through it.
 */
import { vi } from "vitest";
import { TIMING_FALLBACK } from "@kb/ui-sdk";
import { sceneContract } from "@kb/ui-test-kit";
import type * as ThreeWebGpu from "three/webgpu";
import { mountArena } from "./arena-scene";

vi.mock("three/webgpu", async (importOriginal) => ({
  ...(await importOriginal<typeof ThreeWebGpu>()),
  ...(await import("@kb/ui-test-kit")).FAKE_WEBGPU,
}));

sceneContract(
  [
    [
      "the Arena",
      (host, reducedMotion) =>
        mountArena(host, {
          palette: { ground: "#ddd", edge: "#aaa", hue: "#c60", ink: "#333", accent: "#333" },
          dark: false,
          colors: { purple: "#93e", ship: "#fff", shipShare: 1, head: "#333" },
          timing: TIMING_FALLBACK,
          reducedMotion,
          pointer: { now: () => null },
          seed: 7,
        }),
    ],
  ],
  "still",
);
