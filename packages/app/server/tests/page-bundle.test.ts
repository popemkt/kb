/**
 * What every visit downloads: the page's eager bundle, which is the entry
 * script of `index.html` and each chunk it modulepreloads, and the worker
 * its query engine runs in. The query engine is its
 * worker's alone (DESIGN-UI.md → Replica queries), and the modules an
 * extension's page half reads are served whole, so a half may name anything
 * in them (DESIGN-UI.md → Extension UI halves): no eager chunk may carry
 * either. What the page does carry is zod's English words, without which a
 * refused input gives no reason. The worker carries the engine and what reads
 * a family's values, and no family's declaration. Each stays inside a byte
 * budget, so a win on the page's first load stays won (DESIGN-UI.md →
 * Delivery).
 *
 * The property is the bundler's, not the import graph's: a module reachable
 * from the page is dropped when no export of it is used, so only a build can
 * say what the page carries. This builds the UI into a scratch directory,
 * as the page ships it: a production build, which names no path of the
 * checkout, so the measure is the same wherever the checkout lives.
 *
 * Red cases: import `serveIndex` into a module the page draws with; import
 * `page-modules.ts` statically where a half is loaded (`ui-plugins.ts`);
 * import `BUNDLED_DECLARATIONS` into the worker's entry.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { UI_ROOT } from "../src/paths.ts";

/** The checkout the page is built from: no byte of what it ships may depend on where it lives. */
const CHECKOUT = resolve(UI_ROOT, "..", "..", "..");

/** What only the query engine says: the refusal its planner gives a variable nothing binds. */
const ENGINE = /Query for unknown vars/;

/** What only a page half can name of the page's own modules: zod's words in a language kb never asks it for. */
const SERVED_WHOLE = /Ungültige Eingabe/;

/** What zod says of a value of the wrong type once it has its English words; without them, only "Invalid input". */
const ENGLISH = /Invalid input: expected/;

/** An icon in a weight kb never draws it in, as an entry of its Phosphor module's map. */
const UNDRAWN = /\[["'`](?:thin|light)["'`],\s*[\w$.]+\.createElement\(/;

/** What only a declaration says: the name a family's seed gives one of its nodes. */
const DECLARED = /Light trails/;

/** The file of the worker a page starts its query engine in (`engine/index.worker.ts`). */
const ENGINE_WORKER = /^index\.worker-.*\.js$/;

/**
 * The most `key` may measure: the `page-eager` budget's limit for it, which
 * the harness's ledger states and answers (DESIGN.md → Budgets). Its history
 * is the base's reason and the change files.
 */
function budget(key: "bytes" | "files" | "worker"): number {
  const ask = Bun.spawnSync(
    ["bun", join(CHECKOUT, "harness/src/budgets.ts"), "limit", "page-eager", key],
    { cwd: CHECKOUT, stdout: "pipe", stderr: "pipe" },
  );
  if (ask.exitCode !== 0) throw new Error(`the page-eager budget: ${ask.stderr.toString()}`);
  return Number(ask.stdout.toString().trim());
}

/** The chunks `index.html` loads before anything else: its module scripts and modulepreloads. */
function eagerChunks(html: string): string[] {
  const scripts = [...html.matchAll(/<script[^>]*type="module"[^>]*src="([^"]+)"/g)];
  const preloads = [...html.matchAll(/<link[^>]*rel="modulepreload"[^>]*href="([^"]+)"/g)];
  return [...scripts, ...preloads].map((m) => m[1] ?? "").filter((src) => src.startsWith("/"));
}

describe("what every visit downloads", () => {
  let out: string;
  beforeAll(async () => {
    out = await mkdtemp(join(tmpdir(), "kb-page-bundle-"));
    // The build the page ships (`bun run build` sets no NODE_ENV, so Vite's
    // production mode): not the test-mode build `bun test`'s NODE_ENV would ask
    // for, which names each module's absolute path.
    const build = Bun.spawnSync(["bun", "x", "vp", "build", "--outDir", out, "--emptyOutDir"], {
      cwd: UI_ROOT,
      env: { ...process.env, NODE_ENV: "production" },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(build.exitCode, build.stderr.toString()).toBe(0);
  }, 120_000);
  afterAll(() => rm(out, { recursive: true, force: true }));

  test("the eager bundle carries only what a page runs, in few files, inside its byte budget", async () => {
    const chunks = eagerChunks(await readFile(join(out, "index.html"), "utf8"));
    expect(chunks.length, "index.html loads an entry and preloads its chunks").toBeGreaterThan(1);

    let bytes = 0;
    const withEngine: string[] = [];
    const withServed: string[] = [];
    const withEnglish: string[] = [];
    const withUndrawn: string[] = [];
    const withCheckout: string[] = [];
    for (const chunk of chunks) {
      const code = await readFile(join(out, chunk), "utf8");
      bytes += Buffer.byteLength(code);
      if (ENGINE.test(code)) withEngine.push(chunk);
      if (SERVED_WHOLE.test(code)) withServed.push(chunk);
      if (ENGLISH.test(code)) withEnglish.push(chunk);
      if (UNDRAWN.test(code)) withUndrawn.push(chunk);
      if (code.includes(CHECKOUT)) withCheckout.push(chunk);
    }
    expect(withEngine, "an eager chunk carries the query engine").toEqual([]);
    expect(withServed, "an eager chunk carries what only a page half may name").toEqual([]);
    expect(withEnglish, "the page has zod's English words, once").toHaveLength(1);
    expect(withUndrawn, "an eager chunk carries an icon's weight kb never draws").toEqual([]);
    // What is measured is what ships, wherever the checkout lives.
    expect(withCheckout, "an eager chunk names the checkout's path").toEqual([]);
    expect(chunks.length, "the eager set's files").toBeLessThanOrEqual(budget("files"));
    expect(bytes, `the eager set is ${bytes} bytes`).toBeLessThanOrEqual(budget("bytes"));
  });

  test("the query engine's worker carries the engine and no family's declaration, inside its byte budget", async () => {
    const workers = (await readdir(join(out, "static"))).filter((f) => ENGINE_WORKER.test(f));
    expect(workers).toHaveLength(1);
    const code = await readFile(join(out, "static", workers[0] ?? ""), "utf8");
    expect(ENGINE.test(code), "the worker runs the engine").toBe(true);
    expect(DECLARED.test(code), "the worker carries a family's declaration").toBe(false);
    const bytes = Buffer.byteLength(code);
    expect(bytes, `the worker is ${bytes} bytes`).toBeLessThanOrEqual(budget("worker"));
  });
});
