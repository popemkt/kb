/**
 * The page's query engine: the replica's `GraphIndex`, in a Web Worker,
 * kept in step with the node set the page holds and asked its queries
 * (`@kb/query` → `serveIndex`; DESIGN-UI.md → Replica queries). Its clock
 * is the page's: Effect's default `Clock` and the person's own time zone, so
 * `kb/today` in a query the page runs is the person's today. It downloads
 * with every page, so it is the engine and what reads a family's values
 * (`BUNDLED_CARRIERS`), and carries no declaration: the page tells it the
 * rest.
 */
import { Effect } from "effect";
import { BUNDLED_CARRIERS } from "@kb/bundled";
import { clockSampler } from "@kb/model";
import { serveIndex, type ToEngine } from "@kb/query";

declare const self: {
  addEventListener(type: "message", listener: (event: { data: ToEngine }) => void): void;
  postMessage(message: unknown): void;
};

const serve = serveIndex(
  // GAP [[01M549TK1WP4E6T4QHNDRSDYQA]] the page reads values with the bundled families' carriers only
  { carriers: BUNDLED_CARRIERS, clock: Effect.runSync(clockSampler) },
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a worker's postMessage takes no origin
  (message) => self.postMessage(message),
  () => performance.now(),
);
self.addEventListener("message", (event) => serve(event.data));
