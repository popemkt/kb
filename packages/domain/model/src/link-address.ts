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

/**
 * A `scheme:` prefix (RFC 3986): a letter, then letters, digits, `+`, `.` or
 * `-` — at least two characters, since one letter and a colon is a Windows
 * drive (`C:\\…`), and no scheme is a single letter.
 */
const SCHEME = /^([a-z][a-z\d+.-]+):/i;
/**
 * `host:port` reads like a scheme to the pattern above, and is not one: a
 * host a bare address may name (`localhost`, or dotted labels), then a port.
 */
const HOST_PORT = /^(localhost|[a-z\d-]+(\.[a-z\d-]+)+):\d+(\/|$)/i;

/**
 * The schemes no link in kb opens: an address that runs script
 * (`javascript:`, `vbscript:`) or carries its own content to render in kb's
 * origin (`data:`, `blob:`). Every other scheme is a place outside kb a link
 * may hand the reader to — a web page, a mail, a file, or an app's deeplink
 * (`obsidian://`, `vscode://`, `slack://`, `tel:`, …) — and the browser, not
 * kb, decides whether and how it opens.
 */
const REFUSED_SCHEMES: ReadonlySet<string> = new Set(["javascript", "vbscript", "data", "blob"]);
/** The schemes whose address names a host, so it is written with `//`: the web's. */
const HOST_SCHEMES: ReadonlySet<string> = new Set(["http", "https"]);

/** The scheme `text` begins with, lowercased, or null — `host:port` has none. */
export function addressScheme(text: string): string | null {
  if (HOST_PORT.test(text)) return null;
  return SCHEME.exec(text)?.[1]?.toLowerCase() ?? null;
}

/**
 * Whether `text` is an absolute address a link in kb may open: it has a
 * scheme, not one of `REFUSED_SCHEMES`, and something after it; a web
 * address carries its `//`.
 */
export function isLinkAddress(text: string): boolean {
  const scheme = addressScheme(text);
  if (scheme === null || REFUSED_SCHEMES.has(scheme)) return false;
  if (text.length === scheme.length + 1) return false;
  return !HOST_SCHEMES.has(scheme) || text.startsWith("//", scheme.length + 1);
}

/** Whether `text` is a web address (`http`/`https`), which names a host. */
export function isWebAddress(text: string): boolean {
  const scheme = addressScheme(text);
  return scheme !== null && HOST_SCHEMES.has(scheme) && isLinkAddress(text);
}
