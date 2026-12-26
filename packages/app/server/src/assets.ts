import { createHash } from "node:crypto";
import { join, normalize, resolve } from "node:path";
import { Effect, Option } from "effect";
import { FileSystem, type File } from "effect/FileSystem";
import * as HttpServerResponse from "effect/unstable/http/HttpServerResponse";
import { assetMediaType } from "@kb/model";
import { containedFile, resolveAssetFile, assetsDir } from "@kb/workspace-fs";
import { bunFileSystemLayer } from "@kb/runtime";
import { DIGEST_NAMED_DIR, keptFile } from "./build-archive.ts";
import { UI_DIST } from "./paths.ts";

/** Resolve Content-Type for a kb asset path; unknown → octet-stream. */
export function assetContentType(absPath: string): string {
  return assetMediaType(absPath) ?? "application/octet-stream";
}

function assetHeaders(abs: string): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": assetContentType(abs),
    "X-Content-Type-Options": "nosniff",
  };
  // SVG can carry scripts when navigated directly; neuter them.
  if (abs.toLowerCase().endsWith(".svg")) {
    headers["Content-Security-Policy"] = "default-src 'none'; style-src 'unsafe-inline'";
  }
  return headers;
}

/** Match pre-Effect `new Response(body, { status })` — no Content-Type. */
function plainStatus(body: string, status: number): HttpServerResponse.HttpServerResponse {
  return HttpServerResponse.raw(body, { status });
}

/**
 * Read-only GET for `.kb/assets/*`. Traversal / missing → 403 / 404.
 * Never lists the directory.
 *
 * Effect program. Symlink escapes are blocked by canonical-path containment
 * (`FileSystem.realPath` under the assets root); the file body is served via
 * `Bun.file` at the Bun.serve response boundary.
 */
export const serveKbAssetEffect = Effect.fn("kb.ui.serveKbAsset")(function* (
  kbRoot: string,
  pathname: string,
): Effect.fn.Return<HttpServerResponse.HttpServerResponse, never, FileSystem> {
  const abs = resolveAssetFile(kbRoot, pathname);
  if (abs === null) {
    return plainStatus("forbidden", 403);
  }
  const contained = yield* containedFile(assetsDir(kbRoot), abs);
  if (contained.kind === "missing") {
    return plainStatus("not found", 404);
  }
  if (contained.kind === "forbidden") {
    return plainStatus("forbidden", 403);
  }
  return HttpServerResponse.raw(Bun.file(contained.path), {
    status: 200,
    headers: assetHeaders(contained.path),
  });
});

/** Promise facade for the WS-free HTTP path / tests. */
export function serveKbAsset(kbRoot: string, pathname: string): Promise<Response> {
  return Effect.runPromise(
    serveKbAssetEffect(kbRoot, pathname).pipe(
      Effect.provide(bunFileSystemLayer),
      Effect.map(HttpServerResponse.toWeb),
    ),
  );
}

/**
 * Who may frame the page (DESIGN.md → Surfaces → Embedding the page): its
 * own origin, and the ones `kb ui --embed-origin` names. With none named,
 * only its own, so no other page can lay kb under its gestures.
 */
export function frameAncestors(embedOrigins: readonly string[]): string {
  return `frame-ancestors ${["'self'", ...embedOrigins].join(" ")}`;
}

/** Each revalidated file's entity tag, by its real path, and the size and mtime it was worked out at. */
const contentTags = new Map<string, { readonly at: string; readonly tag: string }>();

/**
 * The entity tag of the file at `path`: a digest of its bytes, read again
 * only when its size or mtime moved. Those two are no version themselves: a
 * Nix store gives every file one mtime, and `index.html` keeps its size from
 * one build to the next, as only the digests in it change. It is weak, since
 * the file goes out in more than one coding (`delivery.ts`).
 */
const contentTag = Effect.fn("kb.ui.contentTag")(function* (path: string, info: File.Info) {
  const mtime = Option.match(info.mtime, { onNone: () => 0, onSome: (at) => at.getTime() });
  const at = `${info.size}-${mtime}`;
  const known = contentTags.get(path);
  if (known?.at === at) return known.tag;
  const fs = yield* FileSystem;
  const bytes = yield* fs.readFile(path).pipe(Effect.orDie);
  const tag = `W/"${createHash("sha256").update(bytes).digest("base64url")}"`;
  contentTags.set(path, { at, tag });
  return tag;
});

/**
 * How long a client may keep the `ui/dist` file at `path`, `rel` in its
 * build (DESIGN-UI.md → Delivery): a digest-named file for good, anything
 * else (index.html, the public files, the sandbox frame's script) only
 * after asking whether it changed, which its `ETag` answers with a `304`
 * when it has not ({@link contentTag}).
 */
const staticCacheHeaders = Effect.fn("kb.ui.staticCacheHeaders")(function* (
  rel: string,
  path: string,
  info: File.Info,
): Effect.fn.Return<Record<string, string>, never, FileSystem> {
  if (rel.startsWith(DIGEST_NAMED_DIR)) {
    return { "Cache-Control": "public, max-age=31536000, immutable" };
  }
  return { "Cache-Control": "no-cache", ETag: yield* contentTag(path, info) };
});

/**
 * Serve a file from `ui/dist`, or SPA fallback to index.html, saying who
 * may frame it ({@link frameAncestors}) and how long it may be kept
 * ({@link staticCacheHeaders}). Returns null when the UI has not been built.
 */
export const serveStaticEffect = Effect.fn("kb.ui.serveStatic")(function* (
  pathname: string,
  {
    embedOrigins = [],
    builds = null,
    dist = UI_DIST,
  }: {
    /** Who else may frame the page ({@link frameAncestors}). */
    readonly embedOrigins?: readonly string[];
    /** Where earlier builds are kept (`build-archive.ts`); none when null. */
    readonly builds?: string | null;
    readonly dist?: string;
  } = {},
) {
  const framing = { "Content-Security-Policy": frameAncestors(embedOrigins) };
  const fs = yield* FileSystem;
  const indexHtml = join(dist, "index.html");
  // Platform I/O errors become defects; HTTP catchCause maps them to 500.
  if (!(yield* fs.exists(indexHtml).pipe(Effect.orDie))) {
    return null as HttpServerResponse.HttpServerResponse | null;
  }

  const rel = pathname === "/" ? "index.html" : pathname.replace(/^\//, "");
  const candidate = normalize(join(dist, rel));
  const distResolved = resolve(dist);
  if (candidate !== distResolved && !candidate.startsWith(distResolved + "/")) {
    return plainStatus("forbidden", 403);
  }

  /** The file at `path`, a real path, as `inDist` of its build. */
  const served = (path: string, inDist: string, info: File.Info) =>
    Effect.map(staticCacheHeaders(inDist, path, info), (kept) =>
      HttpServerResponse.raw(Bun.file(path), { status: 200, headers: { ...framing, ...kept } }),
    );

  if (yield* fs.exists(candidate).pipe(Effect.orDie)) {
    const contained = yield* containedFile(dist, candidate);
    if (contained.kind === "ok") {
      return yield* served(contained.path, rel, contained.info);
    }
    if (contained.kind === "forbidden") {
      return plainStatus("forbidden", 403);
    }
    // missing after exists: race / broken link — fall through to SPA
  }

  // A digest-named file this build does not have is an earlier build's,
  // asked for by a tab of it: served from the builds kept for such tabs
  // (`build-archive.ts`), else not found. Never the page: a module that
  // answers with HTML fails as a module that is broken, not as one missing.
  if (rel.startsWith(DIGEST_NAMED_DIR)) {
    const kept = builds === null ? null : yield* keptFile(builds, rel);
    if (kept === null) return plainStatus("not found", 404);
    return yield* served(kept.path, rel, kept.info);
  }

  // SPA fallback
  const index = yield* fs.realPath(indexHtml).pipe(Effect.orDie);
  return yield* served(index, "index.html", yield* fs.stat(index).pipe(Effect.orDie));
});

/** Promise facade for the WS-free HTTP path / tests. */
export function serveStatic(pathname: string): Promise<Response | null> {
  return Effect.runPromise(
    serveStaticEffect(pathname).pipe(
      Effect.provide(bunFileSystemLayer),
      Effect.map((resp) => (resp === null ? null : HttpServerResponse.toWeb(resp))),
    ),
  );
}

export { UI_DIST };
