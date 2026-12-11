/**
 * The short label a url value shows: where it goes, not how it is spelled.
 *
 * A web address drops its scheme, a leading `www.` and a trailing slash, and
 * a long path keeps its first and last segment around an ellipsis; a
 * `mailto:` link shows its address; any other link (an app's deeplink, a
 * file) keeps its scheme, which is where it goes, and is cut at the length.
 * The full url is never lost: the link's `title` and the browser's status
 * bar carry it.
 */
import { isWebAddress } from "@kb/model";

const MAX = 48;

export function urlLabel(href: string): string {
  const mail = /^mailto:(.*)$/i.exec(href);
  if (mail) return mail[1] ?? href;
  if (!isWebAddress(href)) return href.length <= MAX ? href : `${href.slice(0, MAX - 1)}…`;
  const bare = href.replace(/^[a-z][a-z\d+.-]*:\/\//i, "").replace(/^www\./i, "");
  const trimmed = bare.replace(/\/$/, "");
  if (trimmed.length <= MAX) return trimmed;
  const [host = "", ...rest] = trimmed.split("/");
  const segments = rest.filter((s) => s !== "");
  if (segments.length >= 2) {
    const short = `${host}/${segments[0] ?? ""}/…/${segments.at(-1) ?? ""}`;
    if (short.length <= MAX) return short;
    return `${host}/…/${segments.at(-1) ?? ""}`.slice(0, MAX - 1) + "…";
  }
  return `${trimmed.slice(0, MAX - 1)}…`;
}
