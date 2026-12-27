import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, brotliDecompressSync, zstdDecompressSync } from "node:zlib";
import { Effect, Stream } from "effect";
import { FileSystem } from "effect/FileSystem";
import * as HttpServerResponse from "effect/unstable/http/HttpServerResponse";
import { bunFileSystemLayer } from "@kb/runtime";
import { serveStaticEffect } from "../src/assets.ts";
import {
  acceptedCoding,
  DATA_CODINGS,
  deliver,
  FILE_CODINGS,
  matchesEtag,
  VersionedJson,
  type Answer,
  type Coding,
} from "../src/delivery.ts";

const script = "export const answer = 42;\n".repeat(400);

function request(headers: Record<string, string> = {}, method = "GET"): Request {
  return new Request("http://kb.test/static/x.js", { method, headers });
}

function answer(
  body: string,
  headers: Record<string, string>,
  status = 200,
): HttpServerResponse.HttpServerResponse {
  return HttpServerResponse.raw(body, { status, headers });
}

const sent = (req: Request, res: Answer) => Effect.runPromise(deliver(req, res));

/** What current browsers say they take on a secure page or a local one, and what Safari says before 26. */
const BROWSER = "gzip, deflate, br, zstd";
const OLDER_SAFARI = "gzip, deflate, br";

/** The name of the coding `header` picks, as the wire says it. */
const acceptedEncoding = (header: string | null, codings: readonly Coding[] = FILE_CODINGS) =>
  acceptedCoding(header, codings)?.name ?? null;

describe("what the client accepts", () => {
  test("data goes in zstandard, else brotli, else gzip; a file in brotli, else gzip", () => {
    expect(acceptedEncoding(BROWSER, DATA_CODINGS)).toBe("zstd");
    expect(acceptedEncoding(OLDER_SAFARI, DATA_CODINGS)).toBe("br");
    expect(acceptedEncoding("gzip, deflate", DATA_CODINGS)).toBe("gzip");
    expect(acceptedEncoding(BROWSER, FILE_CODINGS)).toBe("br");
    expect(acceptedEncoding("gzip, deflate", FILE_CODINGS)).toBe("gzip");
  });

  test("brotli before gzip, and an encoding refused with q=0 is not taken", () => {
    expect(acceptedEncoding("gzip, deflate, br, zstd")).toBe("br");
    expect(acceptedEncoding("gzip;q=1.0, br;q=0")).toBe("gzip");
    expect(acceptedEncoding("identity")).toBeNull();
    expect(acceptedEncoding(null)).toBeNull();
  });

  test("the coding weighed highest wins, and * stands for a coding left unnamed", () => {
    expect(acceptedEncoding("br;q=0.5, gzip;q=0.9")).toBe("gzip");
    expect(acceptedEncoding("gzip;q=0.5, br;q=0.5")).toBe("br");
    expect(acceptedEncoding("*")).toBe("br");
    expect(acceptedEncoding("gzip;q=0.8, *;q=0.1")).toBe("gzip");
    expect(acceptedEncoding("*;q=0")).toBeNull();
    expect(acceptedEncoding("br;q=junk, gzip")).toBe("gzip");
  });

  test("an If-None-Match names an ETag weakly, in a list, or as *", () => {
    expect(matchesEtag('W/"a-b"', 'W/"a-b"')).toBe(true);
    expect(matchesEtag('"x", "a-b"', 'W/"a-b"')).toBe(true);
    expect(matchesEtag("*", 'W/"a-b"')).toBe(true);
    expect(matchesEtag('"a-c"', 'W/"a-b"')).toBe(false);
    expect(matchesEtag(null, 'W/"a-b"')).toBe(false);
    expect(matchesEtag('"a-b"', null)).toBe(false);
  });
});

describe("how an answer is sent", () => {
  const js = { "content-type": "text/javascript;charset=utf-8" };

  test("text goes out in brotli or gzip, as accepted, and says it varies by what is accepted", async () => {
    const br = await sent(request({ "accept-encoding": "gzip, br" }), answer(script, js));
    expect(br.headers.get("content-encoding")).toBe("br");
    expect(br.headers.get("vary")).toBe("Accept-Encoding");
    const brBytes = new Uint8Array(await br.arrayBuffer());
    expect(brBytes.length).toBeLessThan(script.length / 10);
    expect(new TextDecoder().decode(brotliDecompressSync(brBytes))).toBe(script);

    const gz = await sent(request({ "accept-encoding": "gzip" }), answer(script, js));
    expect(gz.headers.get("content-encoding")).toBe("gzip");
    const gzBytes = new Uint8Array(await gz.arrayBuffer());
    expect(new TextDecoder().decode(gunzipSync(gzBytes))).toBe(script);
  });

  test("a client that accepts no encoding, a small body, and media go out as they are", async () => {
    const plain = await sent(request(), answer(script, js));
    expect(plain.headers.get("content-encoding")).toBeNull();
    expect(plain.headers.get("vary")).toBe("Accept-Encoding");
    expect(await plain.text()).toBe(script);

    const small = await sent(request({ "accept-encoding": "br" }), answer("{}", js));
    expect(small.headers.get("content-encoding")).toBeNull();
    expect(await small.text()).toBe("{}");

    const png = await sent(
      request({ "accept-encoding": "br" }),
      answer(script, { "content-type": "image/png" }),
    );
    expect(png.headers.get("content-encoding")).toBeNull();
    expect(png.headers.get("vary")).toBeNull();
  });

  test("a revalidation of the bytes the client holds is a 304 that keeps the caching headers", async () => {
    const headers = {
      ...js,
      etag: 'W/"1-2"',
      "cache-control": "no-cache",
      "content-security-policy": "frame-ancestors 'self'",
    };
    const res = await sent(
      request({ "if-none-match": 'W/"1-2"', "accept-encoding": "br" }),
      answer(script, headers),
    );
    expect(res.status).toBe(304);
    expect(await res.text()).toBe("");
    expect(res.headers.get("etag")).toBe('W/"1-2"');
    expect(res.headers.get("vary")).toBe("Accept-Encoding");
    expect(res.headers.get("cache-control")).toBe("no-cache");
    expect(res.headers.get("content-security-policy")).toBe("frame-ancestors 'self'");

    const changed = await sent(request({ "if-none-match": 'W/"1-1"' }), answer(script, headers));
    expect(changed.status).toBe(200);
  });

  test("an answer that is not a 200 is sent untouched", async () => {
    const failed = await sent(request({ "accept-encoding": "br" }), answer(script, js, 500));
    expect(failed.status).toBe(500);
    expect(failed.headers.get("content-encoding")).toBeNull();
    expect(await failed.text()).toBe(script);
  });

  test("a streamed body and an event stream go as they are written, never gathered to be encoded", async () => {
    const streamed = HttpServerResponse.stream(Stream.make(new TextEncoder().encode(script)), {
      contentType: "text/javascript",
    });
    const sentStream = await sent(request({ "accept-encoding": "br" }), streamed);
    expect(sentStream.headers.get("content-encoding")).toBeNull();
    expect(await sentStream.text()).toBe(script);

    const events = await sent(
      request({ "accept-encoding": "br" }),
      answer(script, { "content-type": "text/event-stream" }),
    );
    expect(events.headers.get("content-encoding")).toBeNull();
    expect(events.headers.get("vary")).toBeNull();
  });

  test("a body the client cannot keep goes in the quickest coding it takes", async () => {
    const json = { "content-type": "application/json;charset=utf-8" };
    const first = await sent(request({ "accept-encoding": BROWSER }), answer(script, json));
    expect(first.headers.get("content-encoding")).toBe("zstd");
    const bytes = new Uint8Array(await first.arrayBuffer());
    expect(new TextDecoder().decode(zstdDecompressSync(bytes))).toBe(script);

    const file = { ...js, "cache-control": "public, max-age=31536000, immutable" };
    const kept = await sent(request({ "accept-encoding": BROWSER }), answer(script, file));
    expect(kept.headers.get("content-encoding")).toBe("br");
  });

  test("a receipt to a POST is encoded too, but a POST is never answered 304", async () => {
    const headers = { "content-type": "application/json;charset=utf-8", etag: 'W/"1-2"' };
    const posted = await sent(
      request({ "accept-encoding": "br", "if-none-match": 'W/"1-2"' }, "POST"),
      answer(script, headers),
    );
    expect(posted.status).toBe(200);
    expect(posted.headers.get("content-encoding")).toBe("br");
  });
});

const json = JSON.stringify({ nodes: script });

/** `json` at `version`, and how often its text was made. */
function versioned(text = json) {
  let made = 0;
  const answered = new VersionedJson("7.42", () => {
    made += 1;
    return text;
  });
  return { answered, made: () => made };
}

describe("JSON at a version", () => {
  const DECODED = [
    [BROWSER, "zstd", zstdDecompressSync],
    [OLDER_SAFARI, "br", brotliDecompressSync],
    ["gzip, deflate", "gzip", gunzipSync],
    ["identity", null, (bytes: Uint8Array) => bytes],
  ] as const;

  test("reads the same in every coding, revalidated on each use, and is made once for each", async () => {
    const { answered, made } = versioned();
    for (const [accepts, coding, decode] of DECODED) {
      const before = made();
      for (let read = 0; read < 2; read++) {
        const res = await sent(request({ "accept-encoding": accepts }), answered);
        expect(res.status).toBe(200);
        expect(res.headers.get("content-encoding")).toBe(coding);
        expect(res.headers.get("content-type")).toBe("application/json;charset=utf-8");
        expect(res.headers.get("etag")).toBe('"7.42"');
        expect(res.headers.get("cache-control")).toBe("no-cache");
        expect(res.headers.get("vary")).toBe("Accept-Encoding");
        const bytes = decode(new Uint8Array(await res.arrayBuffer()));
        expect(new TextDecoder().decode(bytes)).toBe(json);
      }
      expect(made()).toBe(before + 1);
    }
  });

  test("a client that holds the version is answered 304 without the text being made", async () => {
    const { answered, made } = versioned();
    const held = await sent(
      request({ "if-none-match": '"7.42"', "accept-encoding": BROWSER }),
      answered,
    );
    expect(held.status).toBe(304);
    expect(held.headers.get("etag")).toBe('"7.42"');
    expect(held.headers.get("vary")).toBe("Accept-Encoding");
    expect(await held.text()).toBe("");
    expect(made()).toBe(0);
  });

  test("a small text goes as it is", async () => {
    const res = await sent(request({ "accept-encoding": BROWSER }), versioned("{}").answered);
    expect(res.headers.get("content-encoding")).toBeNull();
    expect(await res.text()).toBe("{}");
  });
});

describe("how long a ui/dist file is kept", () => {
  /** Every file of a Nix store is of this moment. */
  const STORE_MTIME = new Date(1000);
  let at: string;
  /** The files read whole, in order. */
  let read: string[];
  beforeAll(async () => {
    at = await mkdtemp(join(tmpdir(), "kb-kept-"));
  });
  afterAll(() => rm(at, { recursive: true, force: true }));

  /** A build installed at `name`, whose page loads `entry`; its files are of `mtime`. */
  async function installed(name: string, entry: string, mtime = STORE_MTIME): Promise<string> {
    const dist = join(at, name);
    await mkdir(join(dist, "static"), { recursive: true });
    for (const [file, body] of [
      ["index.html", `<script type="module" src="/static/${entry}"></script>`],
      ["favicon.svg", "<svg/>"],
      [`static/${entry}`, script],
    ] as const) {
      await writeFile(join(dist, file), body);
      await utimes(join(dist, file), mtime, mtime);
    }
    return dist;
  }

  /** What `dist` answers for `path`, as it is sent to a browser that holds `held`. */
  async function asked(dist: string, path: string, held: string | null = null): Promise<Response> {
    read = [];
    const response = await Effect.runPromise(
      Effect.gen(function* () {
        const fs = yield* FileSystem;
        const noted = {
          ...fs,
          readFile: (file: string) => {
            read.push(file);
            return fs.readFile(file);
          },
        };
        return yield* serveStaticEffect(path, { dist }).pipe(
          Effect.provideService(FileSystem, noted),
        );
      }).pipe(Effect.provide(bunFileSystemLayer)),
    );
    if (response === null) throw new Error("no page");
    return sent(request(held === null ? {} : { "if-none-match": held }), response);
  }

  test("the bundler's digest-named output for good, with no revalidation", async () => {
    const dist = await installed("named", "kb-aaaaaaaa.js");
    const res = await asked(dist, "/static/kb-aaaaaaaa.js");
    expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(res.headers.get("etag")).toBeNull();
    expect(read).toEqual([]);
  });

  test("the page of a new build is sent, though its size and mtime are the old one's", async () => {
    const before = await installed("before", "kb-aaaaaaaa.js");
    const after = await installed("after", "kb-bbbbbbbb.js");
    // The page itself, and a route of the app, which is the page.
    for (const path of ["/", "/node/n.a"]) {
      const first = await asked(before, path);
      expect(first.headers.get("cache-control")).toBe("no-cache");
      const held = first.headers.get("etag");
      expect((await asked(before, path, held)).status).toBe(304);
      const updated = await asked(after, path, held);
      expect(updated.status).toBe(200);
      expect(await updated.text()).toContain("kb-bbbbbbbb.js");
    }
  });

  test("a file whose bytes are the same is not sent again, whichever build it is of", async () => {
    const held = (await asked(await installed("one", "kb-cccccccc.js"), "/favicon.svg")).headers;
    const next = await installed("two", "kb-dddddddd.js", new Date("2026-12-27T00:00:00Z"));
    expect((await asked(next, "/favicon.svg", held.get("etag"))).status).toBe(304);
  });

  test("its bytes are read for its version once, and again when it was written", async () => {
    const dist = await installed("read", "kb-eeeeeeee.js");
    const first = await asked(dist, "/");
    expect(read).toHaveLength(1);
    await asked(dist, "/");
    await asked(dist, "/node/n.a");
    expect(read).toEqual([]);
    await installed("read", "kb-ffffffff.js", new Date("2026-12-27T00:00:00Z"));
    expect((await asked(dist, "/", first.headers.get("etag"))).status).toBe(200);
    expect(read).toHaveLength(1);
  });
});
