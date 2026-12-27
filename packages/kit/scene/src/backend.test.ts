import { describe, expect, it } from "vitest";
import { drawnInSoftware } from "./backend";

const UNMASKED = 0x9246;
const RENDERER = 0x1f01;

/** A context that says `renderer` of itself, and `unmasked` to who asks for the real name (null: it has no more to say). */
function context(renderer: string, unmasked: string | null): WebGL2RenderingContext {
  const said = {
    RENDERER,
    getExtension: () => (unmasked === null ? null : { UNMASKED_RENDERER_WEBGL: UNMASKED }),
    getParameter: (asked: number) => (asked === UNMASKED ? unmasked : renderer),
  };
  return said as unknown as WebGL2RenderingContext;
}

describe("who draws a WebGL context", () => {
  it.each([
    "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)",
    "ANGLE (Mesa, llvmpipe (LLVM 19.1.7, 256 bits), OpenGL 4.5)",
    "ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0, D3D11)",
    "ANGLE (Apple, Apple Software Renderer, OpenGL 4.1)",
  ])("the processor: %s", (name) => {
    expect(drawnInSoftware(context("WebKit WebGL", name))).toBe(true);
  });

  it.each([
    "ANGLE (Intel, Mesa Intel(R) UHD Graphics 620 (KBL GT2), OpenGL 4.6)",
    "ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)",
    "ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)",
    "ANGLE (VMware, Inc., SVGA3D; build: RELEASE; LLVM;, OpenGL 4.1)",
    "Apple GPU",
  ])("a graphics card: %s", (name) => {
    expect(drawnInSoftware(context("WebKit WebGL", name))).toBe(false);
  });

  it("reads the plain name where a browser has no other, and takes one that hides it for a card", () => {
    expect(drawnInSoftware(context("llvmpipe, or similar", null))).toBe(true);
    expect(drawnInSoftware(context("Mozilla", null))).toBe(false);
  });
});
