import { globSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, type PlaywrightTestConfig } from "playwright/test";
import durations from "./render-durations.json" with { type: "json" };
import { renderShard } from "./render-shards.ts";

/**
 * `text` matched literally in a RegExp. Playwright loads this config under
 * CI's Node, which has no `RegExp.escape`.
 */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

const isCI = process.env.CI !== undefined && process.env.CI !== "";

// Headless Chromium hides WebGPU behind `--enable-unsafe-webgpu`. With it, a
// machine that has an adapter proves the WebGPU path; one without falls back
// to WebGL2, and the specs read which (`gpu` in harness-test.ts). On Linux,
// Chromium reaches a real GPU (Mesa's radv, say) only through Vulkan, for
// WebGPU and for ANGLE's WebGL alike; without these it draws in SwiftShader
// even where a GPU is present. A Linux host with no GPU still falls back to
// SwiftShader. macOS needs none of them: Metal is the default there.
const chromiumGpuArgs = [
  "--enable-unsafe-webgpu",
  ...(process.platform === "linux" ? ["--enable-features=Vulkan", "--use-angle=vulkan"] : []),
];

type Use = NonNullable<PlaywrightTestConfig["use"]>;

const CHROMIUM: Use = {
  browserName: "chromium",
  // Chromium's new headless mode, not the headless shell: the shell hands
  // out a WebGPU adapter but cannot present to a canvas, so every WebGPU
  // scene stalls until its device is lost.
  channel: "chromium",
  // Playwright hides scrollbars in headless Chromium by default; kept, the
  // page lays out with classic scrollbars, as Chromium on Linux and Windows
  // does for a person, so a gutter a scroller keeps shows in every spec.
  launchOptions: { args: chromiumGpuArgs, ignoreDefaultArgs: ["--hide-scrollbars"] },
};

const webkit = process.env.KB_WEBKIT;

/** Safari's engine. What it proves of Safari, and what it cannot: docs/ci.md → Safari. */
const WEBKIT: Use = {
  browserName: "webkit",
  // Playwright's WebKit has no GPU here: a moving backdrop takes every frame
  // a test waits for.
  contextOptions: { reducedMotion: "reduce" },
  // Where the WebKit Playwright downloads cannot start, one that can.
  launchOptions: webkit === undefined ? {} : { executablePath: webkit },
};

/**
 * The specs only a GPU can answer, so only the `macos` project has them, and
 * CI asks it of each nightly (docs/ci.md → What waits for a Mac). Every other
 * spec is `portable`, asked of each change on Linux, where a runner without a
 * GPU still gives WebGPU through SwiftShader's Vulkan. A spec is listed
 * because of what it reads:
 * - Metal: `backdrop-load` compiles and first paints every GPU backdrop on
 *   it, so a shader Metal refuses fails there. The other backdrop specs
 *   measure what the page does with a backdrop that already draws, which is
 *   the same on any adapter, so only `backdrop-navigation`, whose frames are
 *   timed, is listed with it. A backdrop stands still where the processor
 *   draws it: `backdrop-rest` holds it to whichever of the two it runs on;
 * - a GPU at all: `canvas3d`, `lab`, `render-force3d` and
 *   `unicorn-cold-start` take SwiftShader's GPU process down, and
 *   `canvas3d-webgl2` runs past its time limit on it (CI probe 51637089147).
 * A new spec is portable until it is listed. Listed, no change waits for its
 * answer, so a portable spec that fails on Linux is made to pass there unless
 * it is the GPU it lacks; it is never retried.
 */
const GPU_SPECS =
  /\/(backdrop-load|backdrop-navigation|canvas3d[^/]*|lab|render-force3d|unicorn-cold-start)\.e2e\.ts$/;

/**
 * The specs that measure what the platform lays out, its fonts, its
 * scrollbars and its colour: portable, and once more on macOS.
 */
const PLATFORM_SPECS = /\/(design-system|scrollbars|typography)\.e2e\.ts$/;

interface Project {
  readonly name: string;
  readonly testMatch?: RegExp[];
  readonly testIgnore?: RegExp;
  readonly grep?: RegExp;
  readonly use: Use;
}

/**
 * Chromium runs every spec: `portable` those that need no GPU, `macos` those
 * that do and the platform's again. WebKit runs the tests tagged `@webkit` again, whichever spec they are
 * in: one of each thing a person does that a browser has its own way of doing.
 */
const PROJECTS: readonly Project[] = [
  { name: "macos", testMatch: [GPU_SPECS, PLATFORM_SPECS], use: CHROMIUM },
  { name: "portable", testIgnore: GPU_SPECS, use: CHROMIUM },
  { name: "webkit", grep: /@webkit/, use: WEBKIT },
];

/** What each project's specs took on CI, in ms; a project of one shard needs none. */
const measured: Readonly<Partial<Record<string, Readonly<Partial<Record<string, number>>>>>> =
  durations;

const config = defineConfig({
  testDir: "./tests-render",
  testMatch: "**/*.e2e.ts",
  projects: [...PROJECTS],
  fullyParallel: true,
  // Why one on CI: docs/ci.md → Scheduling and selection.
  workers: isCI ? 1 : undefined,
  forbidOnly: isCI,
  // A retry would hide exactly the order and timing faults this suite exists
  // to surface; a flaky spec is fixed, never retried into green.
  retries: 0,
  timeout: 60_000,
  reporter: "list",
  globalSetup: "./tests-render/global-setup.ts",
  use: {
    // Each test's `baseURL` is its own harness (`tests-render/harness-test.ts`).
    viewport: { width: 1280, height: 900 },
    deviceScaleFactor: 1,
  },
});

const shard = process.env.KB_RENDER_SHARD;
if (shard !== undefined) {
  const { testDir, testMatch } = config;
  if (testDir === undefined || typeof testMatch !== "string") {
    throw new Error("Render sharding requires the suite's testDir and testMatch glob");
  }
  const cwd = fileURLToPath(new URL(testDir, import.meta.url));
  const files = globSync(testMatch, { cwd }).filter((file) => !file.startsWith("node_modules/"));
  config.projects = PROJECTS.map((project) => {
    const projectFiles = files.filter(
      (file) =>
        (project.testMatch?.some((specs) => specs.test(`/${file}`)) ?? true) &&
        !(project.testIgnore?.test(`/${file}`) ?? false),
    );
    return {
      ...project,
      testMatch: renderShard(projectFiles, measured[project.name] ?? {}, shard).map(
        (file) => new RegExp(`/${escapeRegExp(file)}$`),
      ),
    };
  });
}

export default config;
