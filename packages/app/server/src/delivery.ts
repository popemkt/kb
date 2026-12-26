/**
 * How an HTTP answer travels to the client (DESIGN-UI.md → Delivery): a
 * revalidation of bytes the client already holds is answered `304`, and a
 * text body goes out in the best encoding the client accepts. This is the
 * one place either happens; a route says only what it answers — a file the
 * client may keep (`Cache-Control`, `ETag`), JSON at a version
 * ({@link VersionedJson}), or a body of its own — never how it is sent.
 */
import { createHash } from "node:crypto";
import { brotliCompressSync, constants, gzipSync, zstdCompressSync } from "node:zlib";
import { Effect, Predicate } from "effect";
import * as HttpServerResponse from "effect/unstable/http/HttpServerResponse";

/** Match Bun/Web `Response.json` Content-Type exactly. */
export const JSON_CONTENT_TYPE = "application/json;charset=utf-8";

/** A content coding the server sends: its name on the wire, and how it encodes. */
export interface Coding {
  readonly name: "br" | "gzip" | "zstd";
  readonly encode: (bytes: Uint8Array) => Uint8Array<ArrayBuffer>;
}

const brotli = (quality: number): Coding => ({
  name: "br",
  encode: (bytes) =>
    brotliCompressSync(bytes, {
      params: {
        [constants.BROTLI_PARAM_QUALITY]: quality,
        [constants.BROTLI_PARAM_SIZE_HINT]: bytes.length,
      },
    }),
});
const zstd = (level: number): Coding => ({
  name: "zstd",
  encode: (bytes) =>
    zstdCompressSync(bytes, { params: { [constants.ZSTD_c_compressionLevel]: level } }),
});
const GZIP: Coding = { name: "gzip", encode: (bytes) => gzipSync(bytes) };

/**
 * The codings of a file, in the order the server prefers them: the smallest
 * first, since a file is encoded once a process and sent again and again.
 * Brotli 11 would save a further ~10% at ~50x the time.
 */
export const FILE_CODINGS: readonly Coding[] = [brotli(6), GZIP];

/**
 * The codings of data, in the order the server prefers them: the quickest
 * first, since a write changes data and it is encoded again. Zstandard at 1
 * takes a quarter of brotli's time for a body a fifth larger, which matters
 * most for the largest (`/api/graph`), as the server does nothing else
 * meanwhile. A client that does not take it (Safari before 26.3) gets the next.
 */
export const DATA_CODINGS: readonly Coding[] = [zstd(1), brotli(4), GZIP];

/** Bodies smaller than this go out as they are: the encoding would cost more than it saves. */
const MIN_ENCODED_BYTES = 1024;

/**
 * Text the server sends whole: script, style, markup, JSON, SVG. Media is
 * compressed already, and an event stream is written as it happens, so
 * neither is encoded here.
 */
const COMPRESSIBLE =
  /^(?:text\/(?!event-stream)|application\/(?:json|javascript|manifest\+json)|image\/svg\+xml)/i;

/** The headers a `304` repeats from the `200` it stands for (RFC 9110 §15.4.5). */
const NOT_MODIFIED_HEADERS = [
  "cache-control",
  "content-location",
  "content-security-policy",
  "date",
  "etag",
  "expires",
  "vary",
] as const;

/** Each coding `header` (an `Accept-Encoding`) names, with its weight (RFC 9110 §12.5.3). */
function weights(header: string): Map<string, number> {
  const named = new Map<string, number>();
  for (const part of header.split(",")) {
    const [token = "", ...params] = part.trim().toLowerCase().split(";");
    if (token.trim() === "") continue;
    const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
    const weight = q === undefined ? 1 : Number(q.slice(2));
    named.set(token.trim(), Number.isFinite(weight) ? weight : 0);
  }
  return named;
}

/**
 * The coding of `codings` that `header` (an `Accept-Encoding`) weighs
 * highest, or none: a coding it does not name takes `*`'s weight, a weight
 * of 0 refuses, and of two codings weighed alike the earlier one wins.
 */
export function acceptedCoding(header: string | null, codings: readonly Coding[]): Coding | null {
  if (header === null) return null;
  const named = weights(header);
  const weightOf = ({ name }: Coding) => named.get(name) ?? named.get("*") ?? 0;
  let best: Coding | null = null;
  for (const coding of codings) {
    if (weightOf(coding) > 0 && (best === null || weightOf(coding) > weightOf(best))) best = coding;
  }
  return best;
}

/** An entity tag without its weakness, as a weak comparison reads it. */
function opaque(tag: string): string {
  return tag.trim().replace(/^W\//, "");
}

/** Whether `ifNoneMatch` (an `If-None-Match`) names `etag`, compared weakly as RFC 9110 §13.1.2 says. */
export function matchesEtag(ifNoneMatch: string | null, etag: string | null): boolean {
  if (ifNoneMatch === null || etag === null) return false;
  const ours = opaque(etag);
  return ifNoneMatch.split(",").some((tag) => tag.trim() === "*" || opaque(tag) === ours);
}

/** A body as it is sent: its bytes, in `coding`, or as they are when that is null. */
interface Sent {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly coding: Coding | null;
}

/** `bytes` in `coding`, by `encode`; as they are when there is no coding or it would save nothing. */
function bodyIn(
  bytes: Uint8Array<ArrayBuffer>,
  coding: Coding | null,
  encode: (bytes: Uint8Array, coding: Coding) => Uint8Array<ArrayBuffer>,
): Sent {
  return coding === null || bytes.length < MIN_ENCODED_BYTES
    ? { bytes, coding: null }
    : { bytes: encode(bytes, coding), coding };
}

const afresh = (bytes: Uint8Array, coding: Coding) => coding.encode(bytes);

/** Files' encodings by their bytes' SHA-256, oldest first, so a page's chunks are encoded once a process. */
const encoded = new Map<string, Uint8Array<ArrayBuffer>>();
let encodedBytes = 0;
const ENCODED_BUDGET_BYTES = 64 * 1024 * 1024;

/** `bytes`, a file's, in `coding`: from {@link encoded} when they were encoded before. */
function onceAProcess(bytes: Uint8Array, coding: Coding): Uint8Array<ArrayBuffer> {
  const key = `${coding.name}:${createHash("sha256").update(bytes).digest("base64url")}`;
  const kept = encoded.get(key);
  if (kept !== undefined) {
    // Most recently used goes last, so the budget evicts the coldest.
    encoded.delete(key);
    encoded.set(key, kept);
    return kept;
  }
  const out = coding.encode(bytes);
  encoded.set(key, out);
  encodedBytes += out.length;
  for (const [oldest, body] of encoded) {
    if (encodedBytes <= ENCODED_BUDGET_BYTES) break;
    encoded.delete(oldest);
    encodedBytes -= body.length;
  }
  return out;
}

/**
 * JSON that a write changes, at the version that names it (`/api/graph`).
 * The version is its entity tag, so a client that holds it is answered
 * without the text being made: `text` is asked for only to be sent. What
 * was sent is kept here, so the text is made and encoded once a version for
 * each coding clients take, and goes when its owner moves to the next.
 */
export class VersionedJson {
  readonly version: string;
  readonly #text: () => string;
  readonly #sent = new Map<Coding | null, Sent>();

  constructor(version: string, text: () => string) {
    this.version = version;
    this.#text = text;
  }

  sentIn(coding: Coding | null): Sent {
    let sent = this.#sent.get(coding);
    if (sent === undefined) {
      sent = bodyIn(new TextEncoder().encode(this.#text()), coding, afresh);
      this.#sent.set(coding, sent);
    }
    return sent;
  }
}

/** What a route answers, for {@link deliver} to send. */
export type Answer = HttpServerResponse.HttpServerResponse | VersionedJson;

/** Whether `headers` are a file's, which the client may keep: it names its version, or is kept for good. */
function isFile(headers: Headers): boolean {
  return headers.has("etag") || /\bimmutable\b/i.test(headers.get("cache-control") ?? "");
}

function withVary(headers: Headers, name: string): void {
  const vary = headers.get("vary");
  if (vary === null) headers.set("vary", name);
  else if (
    !vary
      .toLowerCase()
      .split(/\s*,\s*/)
      .includes(name.toLowerCase())
  ) {
    headers.set("vary", `${vary}, ${name}`);
  }
}

/** The `304` for `req`, when it is a read that revalidates the `ETag` `headers` carry; else null. */
function notModified(req: Request, headers: Headers): Response | null {
  const read = req.method === "GET" || req.method === "HEAD";
  if (!read || !matchesEtag(req.headers.get("if-none-match"), headers.get("etag"))) return null;
  const repeated = new Headers();
  for (const name of NOT_MODIFIED_HEADERS) {
    const value = headers.get(name);
    if (value !== null) repeated.set(name, value);
  }
  return new Response(null, { status: 304, headers: repeated });
}

/** `sent` as a `200` under `headers`, which then name its coding. */
function responseOf({ bytes, coding }: Sent, headers: Headers): Response {
  if (coding !== null) {
    headers.set("content-encoding", coding.name);
    headers.delete("content-length");
  }
  return new Response(bytes, { status: 200, headers });
}

/** `json` as `req` is sent it: revalidated on every use (`no-cache`) by its version. */
function deliverJson(req: Request, json: VersionedJson): Response {
  const headers = new Headers({
    "content-type": JSON_CONTENT_TYPE,
    "cache-control": "no-cache",
    etag: `"${json.version}"`,
    vary: "Accept-Encoding",
  });
  return (
    notModified(req, headers) ??
    responseOf(
      json.sentIn(acceptedCoding(req.headers.get("accept-encoding"), DATA_CODINGS)),
      headers,
    )
  );
}

/**
 * `answer`, a route's to `req`, as it is sent: `304` when `req` is a read
 * that revalidates the `ETag` it carries, else its text body in the coding
 * `req` accepts, whatever its method (a `POST /api/action` receipt, such as
 * the manifest, is the largest JSON the page reads). A streamed body goes as
 * it is written, never gathered to be encoded. Every answer that could have
 * been encoded says it varies by `Accept-Encoding`, a `304` included, so no
 * cache serves one client's encoding to another.
 */
export const deliver = Effect.fn("kb.ui.deliver")(function* (req: Request, answer: Answer) {
  if (answer instanceof VersionedJson) return deliverJson(req, answer);
  const res = HttpServerResponse.toWeb(answer);
  if (res.status !== 200) return res;

  const type = res.headers.get("content-type");
  const encodable =
    !Predicate.isTagged(answer.body, "Stream") &&
    type !== null &&
    COMPRESSIBLE.test(type) &&
    !res.headers.has("content-encoding");
  const headers = new Headers(res.headers);
  if (encodable) withVary(headers, "Accept-Encoding");

  const held = notModified(req, headers);
  if (held !== null) return held;

  if (!encodable || res.body === null) return res;
  const file = isFile(headers);
  const coding = acceptedCoding(
    req.headers.get("accept-encoding"),
    file ? FILE_CODINGS : DATA_CODINGS,
  );
  const bytes = new Uint8Array(yield* Effect.promise(() => res.arrayBuffer()));
  return responseOf(bodyIn(bytes, coding, file ? onceAProcess : afresh), headers);
});
