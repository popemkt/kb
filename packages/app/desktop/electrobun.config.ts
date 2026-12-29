/**
 * The Electrobun build of kb desktop, for this machine's OS and
 * architecture (Electrobun does not cross-build). `bun run build:app` is a
 * dev build, run beside the checkout it was built from; `bun run build:mac`
 * makes a kb release (`bin/release-bundle`) and builds a stable app that
 * carries it. Only a dev build carries a path of the machine that built it.
 */
import { existsSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import type { ElectrobunConfig } from "electrobun/bun";

const repo = resolve(import.meta.dir, "../../..");
/**
 * What a published build is told of itself (`bin/release-desktop`): the kb
 * version it carries, its build number and the feed it follows. A build made
 * by hand is told nothing, so it carries the checkout's version and never
 * replaces itself with a published one.
 */
// oxlint-disable-next-line node/no-process-env -- the build's one input, which Electrobun's CLI has no argument for
const { KB_DESKTOP_RELEASE } = process.env;
const published: { version: string; build: number; feed: string } | null =
  KB_DESKTOP_RELEASE === undefined ? null : JSON.parse(KB_DESKTOP_RELEASE);
const version: string =
  published?.version ?? (await Bun.file(join(repo, "package.json")).json()).version;
const release = join(repo, "out", `kb-${version}`);

/** The build's channel, as Electrobun reads it: `--env=dev|canary|stable`, dev when absent. */
const channel = process.argv.find((arg) => arg.startsWith("--env="))?.slice("--env=".length);
const dev = channel !== "canary" && channel !== "stable";
if (!dev && !existsSync(release))
  throw new Error(
    `a ${channel} build carries a kb release, and ${release} is missing: run \`sh bin/release-bundle\` first (\`bun run build:mac\` does)`,
  );

export default {
  app: {
    name: "kb",
    identifier: "dev.kb.desktop",
    version,
    description: "kb, the repo-native graph datastore, as a desktop app",
    urlSchemes: ["kb"],
  },
  build: {
    // No `bunVersion`: the app runs on the Bun Electrobun ships, the one its
    // native calls are written for. On Bun 1.5.0 a page's navigation, for
    // one, never arrives.
    bun: {
      entrypoint: "src/shell/electrobun/index.ts",
      // A dev build runs beside the checkout it was built from, whose kb is
      // one of the candidates (src/core/kb-command.ts → kbCandidates); any
      // other build runs the kb it carries or one installed.
      define: {
        KB_DESKTOP_CHECKOUT_KB: JSON.stringify(dev ? join(repo, "bin", "kb") : ""),
        KB_DESKTOP_RELEASE: JSON.stringify(
          published && { build: published.build, feed: published.feed },
        ),
      },
    },
    // Relative, because Electrobun joins every source onto this directory. One
    // it cannot find is a line in its output and no error, so a build to
    // publish is checked for it (bin/release-desktop).
    copy: dev ? {} : { [relative(import.meta.dir, release)]: "kb" },
    mac: { codesign: false, notarize: false, createDmg: false },
  },
  runtime: { exitOnLastWindowClosed: false },
} satisfies ElectrobunConfig;
