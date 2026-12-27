/** Which GPU path three's `WebGPURenderer` settled on (Lab principle T1). */
export type SceneBackend = "WebGPU" | "WebGL2";

/** What a renderer calls itself that is no graphics card: the processor draws all it is asked to. */
const SOFTWARE = /swiftshader|llvmpipe|lavapipe|softpipe|software|basic render/i;

/**
 * Whether the processor draws what `gl` is asked to, as it does where there
 * is no graphics card, by the name its renderer goes by. A browser that hides
 * the name is taken to have a card.
 */
export function drawnInSoftware(gl: WebGLRenderingContext | WebGL2RenderingContext): boolean {
  const unmasked = gl.getExtension("WEBGL_debug_renderer_info")?.UNMASKED_RENDERER_WEBGL;
  return SOFTWARE.test(String(gl.getParameter(unmasked ?? gl.RENDERER)));
}
