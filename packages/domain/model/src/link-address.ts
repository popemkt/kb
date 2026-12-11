/**
 * Which addresses a link in kb may open, stated once.
 *
 * Every surface that turns written text into something a reader follows out
 * of kb asks here: a url field's value (`normalizeUrl`), a markdown link or a
 * bare url in node text (`inline.ts`'s `isSafeHref` and autolink), a canvas
 * item's link (`@kb/canvas`'s `isLinkUrl`), and a link copied out as HTML
 * (`@kb/outline-paste`). So an address one of them opens is an address every
 * one of them opens.
 *
 * Pure and isomorphic: no `URL` global (the iso preset has no DOM types).
 */

/** A `scheme:` prefix (RFC 3986): a letter, then letters, digits, `+`, `.` or `-`. */
const SCHEME = /^([a-z][a-z\d+.-]*):/i;
/**
 * `host:port` reads like a scheme to the pattern above, and is not one: a
 * host a bare address may name (`localhost`, or dotted labels), then a port.
 */
const HOST_PORT = /^(localhost|[a-z\d-]+(\.[a-z\d-]+)+):\d+(\/|$)/i;

/** The schemes a link in kb may open. */
const LINK_SCHEMES: ReadonlySet<string> = new Set(["http", "https", "mailto"]);
/** The schemes whose address names a host, so it is written with `//`: the web's. */
const HOST_SCHEMES: ReadonlySet<string> = new Set(["http", "https"]);

/** The scheme `text` begins with, lowercased, or null — `host:port` has none. */
export function addressScheme(text: string): string | null {
  if (HOST_PORT.test(text)) return null;
  return SCHEME.exec(text)?.[1]?.toLowerCase() ?? null;
}

/**
 * Whether `text` is an absolute address a link in kb may open: its scheme is
 * one of `LINK_SCHEMES`, and a web address carries its `//`.
 */
export function isLinkAddress(text: string): boolean {
  const scheme = addressScheme(text);
  if (scheme === null || !LINK_SCHEMES.has(scheme)) return false;
  return !HOST_SCHEMES.has(scheme) || text.startsWith("//", scheme.length + 1);
}
