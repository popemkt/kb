/**
 * A tab of an earlier build keeps being served its chunks after a release
 * (DESIGN-UI.md → Delivery, "A tab outlives its build"; `build-archive.ts`).
 */
import { describe, expect, spyOn, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import * as HttpServerResponse from "effect/unstable/http/HttpServerResponse";
import { bunFileSystemLayer } from "@kb/runtime";
import { serveStaticEffect } from "../src/assets.ts";
import { entryScriptOf, recordBuild } from "../src/build-archive.ts";

/** A `ui/dist` whose entry is `index-<name>.js`, with `chunks` beside it under `static/`. */
async function build(dist: string, name: string, chunks: Record<string, string>): Promise<void> {
  await rm(dist, { recursive: true, force: true });
  await mkdir(join(dist, "static"), { recursive: true });
  await writeFile(
    join(dist, "index.html"),
    `<script type="module" src="/static/index-${name}.js"></script>`,
  );
  await writeFile(join(dist, "static", `index-${name}.js`), `entry ${name}`);
  for (const [file, body] of Object.entries(chunks)) {
    await writeFile(join(dist, "static", file), body);
  }
}

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);

async function serve(dist: string, builds: string | null, path: string) {
  const response = await run(
    serveStaticEffect(path, { dist, builds }).pipe(Effect.provide(bunFileSystemLayer)),
  );
  if (response === null) throw new Error("no page");
  const web = HttpServerResponse.toWeb(response);
  return { status: web.status, body: await web.text(), cache: web.headers.get("Cache-Control") };
}

async function record(builds: string, dist: string, keep?: number): Promise<void> {
  await run(recordBuild(builds, dist, keep).pipe(Effect.provide(bunFileSystemLayer)));
}

/** Every folder of `dir` read-only, as a package manager installs one. */
async function seal(dir: string): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true }))
    if (entry.isDirectory()) await seal(join(dir, entry.name));
  await chmod(dir, 0o555);
}

/** The lines `run` says on stderr. */
async function stderrOf(body: () => Promise<void>): Promise<string[]> {
  const said: string[] = [];
  const stderr = spyOn(process.stderr, "write").mockImplementation((chunk) => {
    said.push(String(chunk).trimEnd());
    return true;
  });
  try {
    await body();
  } finally {
    stderr.mockRestore();
  }
  return said;
}

describe("the builds kept for open tabs", () => {
  test("serve a chunk of an earlier build after a release replaced ui/dist", async () => {
    const at = await mkdtemp(join(tmpdir(), "kb-builds-"));
    const dist = join(at, "dist");
    const builds = join(at, "builds");
    await build(dist, "a", { "gallery-a1.js": "gallery of a" });
    await record(builds, dist);
    await build(dist, "b", { "gallery-b1.js": "gallery of b" });
    await record(builds, dist);

    expect(await serve(dist, builds, "/static/gallery-a1.js")).toEqual({
      status: 200,
      body: "gallery of a",
      cache: "public, max-age=31536000, immutable",
    });
    expect((await serve(dist, builds, "/static/gallery-b1.js")).body).toBe("gallery of b");
  });

  test("answer a chunk no kept build has as missing, never with the page", async () => {
    const at = await mkdtemp(join(tmpdir(), "kb-builds-"));
    const dist = join(at, "dist");
    await build(dist, "a", {});
    expect((await serve(dist, join(at, "builds"), "/static/gone-x.js")).status).toBe(404);
    expect((await serve(dist, null, "/static/gone-x.js")).status).toBe(404);
    // A route of the app is still the page.
    expect((await serve(dist, null, "/node/abc")).body).toContain("index-a.js");
  });

  test("keep the newest builds, each whole, and forget the older ones", async () => {
    const at = await mkdtemp(join(tmpdir(), "kb-builds-"));
    const dist = join(at, "dist");
    const builds = join(at, "builds");
    for (const name of ["a", "b", "c"]) {
      await build(dist, name, { "shared-1.js": "shared", [`only-${name}.js`]: name });
      await record(builds, dist, 2);
    }

    expect((await readdir(builds)).toSorted()).toEqual(["index-b.js", "index-c.js"]);
    expect((await serve(dist, builds, "/static/only-a.js")).status).toBe(404);
    expect((await serve(dist, builds, "/static/only-b.js")).body).toBe("b");
  });

  test("are removed in their turn when kb is installed read-only", async () => {
    const at = await mkdtemp(join(tmpdir(), "kb-builds-"));
    const builds = join(at, "builds");
    const said = await stderrOf(async () => {
      for (const name of ["a", "b", "c"]) {
        const dist = join(at, name);
        await build(dist, name, { [`only-${name}.js`]: name });
        await seal(dist);
        await record(builds, dist, 2);
      }
    });
    expect(said).toEqual([]);
    expect((await readdir(builds)).toSorted()).toEqual(["index-b.js", "index-c.js"]);
    // What is kept is its owner's to delete.
    await rm(builds, { recursive: true });
    expect(await readdir(at)).not.toContain("builds");
  });

  test("are removed though an earlier kb kept them read-only", async () => {
    const at = await mkdtemp(join(tmpdir(), "kb-builds-"));
    const dist = join(at, "dist");
    const builds = join(at, "builds");
    await build(dist, "a", {});
    await record(builds, dist, 1);
    await chmod(join(builds, "index-a.js", "static"), 0o555);
    await build(dist, "b", {});
    expect(await stderrOf(() => record(builds, dist, 1))).toEqual([]);
    expect(await readdir(builds)).toEqual(["index-b.js"]);
  });

  test("say which old build was not removed, and go on to the next", async () => {
    const at = await mkdtemp(join(tmpdir(), "kb-builds-"));
    const dist = join(at, "dist");
    const builds = join(at, "builds");
    for (const name of ["a", "b", "c"]) {
      await build(dist, name, {});
      await record(builds, dist);
    }
    // Nothing leaves a folder its owner may not write to, though what is kept can still be noted.
    await chmod(builds, 0o555);
    const said = await stderrOf(() => record(builds, dist, 1));
    await chmod(builds, 0o755);
    expect(said).toHaveLength(2);
    for (const [line, name] of [
      [said[0], "b"],
      [said[1], "a"],
    ]) {
      expect(line).toStartWith("kb ui: an old build of the page was not removed: ");
      expect(line).toContain(join(builds, `index-${name}.js`));
    }
    expect((await serve(dist, builds, "/static/index-c.js")).body).toBe("entry c");
  });

  test("count a build a server starts on again as new, without copying it again", async () => {
    const at = await mkdtemp(join(tmpdir(), "kb-builds-"));
    const builds = join(at, "builds");
    const dists = { a: join(at, "a"), b: join(at, "b"), c: join(at, "c") };
    for (const [name, dist] of Object.entries(dists)) await build(dist, name, {});
    await record(builds, dists.a, 2);
    await record(builds, dists.b, 2);
    await record(builds, dists.a, 2);
    await record(builds, dists.c, 2);

    expect((await readdir(builds)).toSorted()).toEqual(["index-a.js", "index-c.js"]);
  });

  test("keep every build of servers that start at once on one archive", async () => {
    const at = await mkdtemp(join(tmpdir(), "kb-builds-"));
    const builds = join(at, "builds");
    const names = ["a", "b", "c", "d", "e", "f"];
    for (const name of names) await build(join(at, name), name, { [`only-${name}.js`]: name });
    await Promise.all(names.map((name) => record(builds, join(at, name))));

    expect((await readdir(builds)).toSorted()).toEqual(names.map((name) => `index-${name}.js`));
    for (const name of names) {
      expect((await serve(join(at, "a"), builds, `/static/only-${name}.js`)).body).toBe(name);
    }
  });

  test("never serve a file outside a kept build's own files, whatever a link says", async () => {
    const at = await mkdtemp(join(tmpdir(), "kb-builds-"));
    const dist = join(at, "dist");
    const builds = join(at, "builds");
    await build(dist, "a", {});
    await record(builds, dist);
    await writeFile(join(at, "secret.txt"), "not a chunk");
    await symlink(join(at, "secret.txt"), join(builds, "index-a.js", "static", "leak.js"));

    expect((await serve(dist, builds, "/static/leak.js")).status).toBe(404);

    // A build whose `static/` is a link elsewhere, and a build that is one.
    const outside = join(at, "outside");
    await mkdir(join(outside, "static"), { recursive: true });
    await writeFile(join(outside, "secret.js"), "not a chunk");
    await writeFile(join(outside, "static", "secret2.js"), "not a chunk");
    await mkdir(join(builds, "index-z.js"));
    await symlink(outside, join(builds, "index-z.js", "static"));
    await symlink(outside, join(builds, "index-y.js"));
    expect((await serve(dist, builds, "/static/secret.js")).status).toBe(404);
    expect((await serve(dist, builds, "/static/secret2.js")).status).toBe(404);
    expect((await serve(dist, builds, "/static/../build.json")).status).not.toBe(200);
  });

  test("record nothing for a dist with no built page, and never fail the server", async () => {
    const at = await mkdtemp(join(tmpdir(), "kb-builds-"));
    await record(join(at, "builds"), join(at, "no-dist"));
    expect(await readdir(at)).toEqual([]);
  });
});

describe("the build a page loads", () => {
  test("is the module script the page's index.html loads, whatever its attributes' order", () => {
    expect(
      entryScriptOf(
        '<script>var a</script><script type="module" crossorigin src="/static/index-fENRSP5E.js"></script>',
      ),
    ).toBe("/static/index-fENRSP5E.js");
    expect(entryScriptOf("<script src='/s/x.js' type=module></script>")).toBe("/s/x.js");
    expect(entryScriptOf('<script src="/legacy.js"></script>')).toBeNull();
    expect(entryScriptOf("<p>no page</p>")).toBeNull();
  });
});
