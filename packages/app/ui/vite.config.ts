import path from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite-plus";

const root = path.dirname(fileURLToPath(import.meta.url));

// `kb ui --dev` spawns `vp dev` and sets KB_UI_API_PORT to the backend port;
// KB_UI_DEV_PORT overrides the Vite listen port. Defaults match the CLI.
const apiPort = process.env.KB_UI_API_PORT ?? "4321";
const devPort = Number(process.env.KB_UI_DEV_PORT ?? 5173);

/**
 * A design system's sheet ships as a string in the page's script (a `?raw`
 * import the painter mounts), where no CSS minifier reaches it: its comments
 * and the whitespace no rule needs are dropped here, so the eager budget
 * pays for its rules alone (DESIGN-UI.md → Delivery). No sheet puts a
 * `{};`, `: ` or `0.` inside a string, where it would matter; a leading
 * zero (`0.5`) is dropped too.
 */
function compactRawSheets(): Plugin {
  return {
    name: "kb:compact-raw-sheets",
    enforce: "post",
    transform(code, id) {
      if (!/\/design-systems\/[^/]+\.css\?raw$/.test(id)) return null;
      const match = /^export default (".*");?\s*$/s.exec(code);
      if (match?.[1] === undefined) return null;
      const sheet: unknown = JSON.parse(match[1]);
      if (typeof sheet !== "string") return null;
      const compact = sheet
        .replaceAll(/\/\*[\s\S]*?\*\//g, "")
        .replaceAll(/\s+/g, " ")
        .replaceAll(/ ?([{};]) ?/g, "$1")
        .replaceAll(/: /g, ":")
        .replaceAll(/(?<![\w.])0\.(?=\d)/g, ".")
        .trim();
      return { code: `export default ${JSON.stringify(compact)};`, map: null };
    },
  };
}

/**
 * Phosphor ships each icon in six weights, all in one module. kb draws four;
 * these two would be downloaded with every icon and never drawn.
 */
const UNDRAWN_WEIGHTS: ReadonlySet<unknown> = new Set(["thin", "light"]);

/**
 * Leaves {@link UNDRAWN_WEIGHTS} out of each icon's module, and fails on a kb
 * module that asks for one, since it would draw nothing.
 */
function drawnIconWeights(): Plugin {
  return {
    name: "kb:drawn-icon-weights",
    enforce: "pre",
    transform(code, id) {
      if (!/\/@phosphor-icons\/react\/dist\/defs\/[^/]+\.js$/.test(id)) {
        const asked = /\bweight\s*[=:]\s*\{?\s*"(\w+)"/g;
        if (code.includes("@phosphor-icons/react"))
          for (const [, weight] of code.matchAll(asked))
            if (UNDRAWN_WEIGHTS.has(weight))
              this.error(`${id} asks for an icon in ${weight}, which the page does not carry`);
        return null;
      }
      // An icon's module is one map: `new Map([["thin", <element>], …])`.
      const map = this.parse(code)
        .body.flatMap((statement) =>
          statement.type === "VariableDeclaration" ? statement.declarations : [],
        )
        .flatMap(({ init }) => (init?.type === "NewExpression" ? init.arguments : []))
        .find((argument) => argument.type === "ArrayExpression");
      if (map === undefined) return null;
      const drawn = map.elements.flatMap((entry) => {
        if (entry?.type !== "ArrayExpression") return [];
        const [weight] = entry.elements;
        const undrawn = weight?.type === "Literal" && UNDRAWN_WEIGHTS.has(weight.value);
        return undrawn ? [] : [code.slice(entry.start, entry.end)];
      });
      return {
        code: `${code.slice(0, map.start)}[${drawn.join(",")}]${code.slice(map.end)}`,
        map: null,
      };
    },
  };
}

/** zod's words in every language but English, which the page speaks (`src/main.tsx`). */
const OTHER_LANGUAGES = /\/zod\/v4\/locales\/(?!en\.js$)/;

/**
 * What every page loads comes in two files (DESIGN-UI.md → Delivery): kb's
 * own code, and the libraries, which a release that moves only kb's code can
 * leave as they are. Left to itself the bundler cuts it by which lazy pages
 * share a module, into dozens of files, each a request and a compression of
 * its own.
 *
 * `$initial` is what the entry imports, however little of it is used, so
 * zod's words in other languages are left out by name: only an extension's
 * page half may name them (`src/page-modules.ts`), and they come with it.
 * Nothing the entry runs reads them, so no group has to follow what its
 * modules import.
 */
const pageFile = (name: string, test: (id: string) => boolean) => ({
  name,
  tags: ["$initial" as const],
  test,
});
const PAGE_FILES = {
  includeDependenciesRecursively: false,
  groups: [
    pageFile("kb", (id) => !id.includes("/node_modules/")),
    pageFile("libraries", (id) => id.includes("/node_modules/") && !OTHER_LANGUAGES.test(id)),
  ],
};

export default defineConfig({
  // Own lint/check block is required: without it, `vp` walks up to
  // the root vite.config.ts and inherits `lint.ignorePatterns: ["ui/**"]`,
  // so `npm run lint` / `npm run check` find zero files.
  lint: {
    ignorePatterns: ["dist/**", "storybook-static/**", "**/node_modules/**"],
    options: {
      // Authoritative typecheck remains `tsc --noEmit` (`npm run typecheck`).
      typeCheck: false,
      typeAware: false,
    },
  },
  check: {
    // Prefer explicit `--no-fmt` in scripts; keep fmt off by default here too.
    fmt: false,
  },
  plugins: [tailwindcss(), react(), compactRawSheets(), drawnIconWeights()],
  build: {
    // `/assets/*` is the kb media route (.kb/assets) on the server; keep the
    // bundler's hashed output out of that namespace or index.html 404s. The
    // server keeps every file under it for good (DESIGN-UI.md → Delivery),
    // so whatever is written here must be named by its digest.
    assetsDir: "static",
    rolldownOptions: { output: { codeSplitting: PAGE_FILES } },
  },
  resolve: {
    alias: {
      "@": path.join(root, "src"),
    },
  },
  server: {
    port: devPort,
    proxy: {
      "/api": {
        target: `http://127.0.0.1:${apiPort}`,
        changeOrigin: true,
      },
      "/assets": {
        target: `http://127.0.0.1:${apiPort}`,
        changeOrigin: true,
      },
      // The sandbox frame's document and script come from the backend, which
      // serves the frame with its policy (DESIGN.md → Sandbox → The frame).
      "/sandbox": {
        target: `http://127.0.0.1:${apiPort}`,
        changeOrigin: true,
      },
      "/ws": {
        target: `ws://127.0.0.1:${apiPort}`,
        ws: true,
        changeOrigin: true,
      },
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.{ts,tsx}"],
    setupFiles: ["src/test-support/setup.ts"],
    // The setup loads the app's host for every file, and a page its lazy
    // chunks: seconds on a host running every suite at once. What is ready
    // ends at once, so only what never comes takes this long.
    hookTimeout: 60_000,
    testTimeout: 60_000,
    // A design system's sheet is imported as text (`?raw`) and is what the
    // design-system contract reads, so the runner keeps raw CSS imports as
    // the build does rather than blanking them as it blanks stylesheets.
    css: { include: [/\.css\?raw$/] },
  },
});
