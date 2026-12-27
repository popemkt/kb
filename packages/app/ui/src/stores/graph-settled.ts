/**
 * When the graph the server holds has settled after a change (DESIGN-UI.md →
 * Delivery, "Read of the graph, by the server"). What only the server can
 * read of the graph is asked for then, and not after each write: a store that
 * several tabs or an agent write to moves many times a second, and each
 * asking costs the server the whole reading.
 *
 * The graph store's `rev` is what it follows: it moves with what the server
 * has committed, whoever wrote it. A write of this tab's own that the server
 * does not have yet moves the page's graph and not the server's, so asking
 * then would answer nothing new, or, while kb is away, only that it is.
 */
import { useGraphStore } from "@/stores/graph.store";

/** How long the graph stays unchanged before it has settled. */
const SETTLED_MS = 1000;
/** How long a graph that never stays unchanged is waited for. */
const WAIT_MAX_MS = 5000;

/**
 * Call `listener` each time the graph has settled after a change; returns the
 * unsubscribe. It answers with what it began, if anything, and is called
 * again only once that is done, however it ended, so one listener costs the
 * server one reading at a time.
 */
export function whenGraphSettles(listener: () => unknown): () => void {
  let { rev } = useGraphStore.getState();
  /** When the first change not told of yet came; undefined while there is none. */
  let since: number | undefined;
  /** Runs while that change may be followed by another. */
  let timer: ReturnType<typeof setTimeout> | undefined;
  let telling = false;
  /** Tell of what has settled, unless what the last telling began still runs, whose end comes back here. */
  const tell = async (): Promise<void> => {
    if (telling || since === undefined || timer !== undefined) return;
    telling = true;
    since = undefined;
    try {
      await listener();
    } catch {
      // A reading that failed is done; what it says of that is its own.
    }
    telling = false;
    void tell();
  };
  const off = useGraphStore.subscribe((state) => {
    if (state.rev === rev) return;
    ({ rev } = state);
    since ??= performance.now();
    clearTimeout(timer);
    timer = setTimeout(
      () => {
        timer = undefined;
        void tell();
      },
      Math.min(SETTLED_MS, since + WAIT_MAX_MS - performance.now()),
    );
  });
  return () => {
    off();
    clearTimeout(timer);
    since = undefined;
  };
}

/** Read now, and again each time the graph has settled, one reading after another; returns the stop. */
export function followGraph(read: () => Promise<void>): () => void {
  const first = read();
  return whenGraphSettles(() => first.then(read, read));
}
