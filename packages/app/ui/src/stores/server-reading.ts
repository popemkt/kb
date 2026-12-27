/**
 * What the page reads of what its server composed (its extensions, their
 * migrations and browser halves, the marketplaces), kept current
 * (DESIGN-UI.md → Delivery, "Asked again, when it failed"). A reader says how it is
 * read, what becomes of an answer and which answer is none. When it is asked
 * again is said here, once: when the page reads the manifest again, and,
 * while the last asking brought nothing, when kb is back. A connection that
 * only opened again moves no manifest, so what was read is not read again.
 */
import type { BrowserHost } from "@kb/ui-sdk";
import { latestRead } from "@/lib/latest-read";
import { subscribeManifest } from "@/lib/manifest";
import { onReachable } from "@/stores/reload";

export interface ServerReading extends ReturnType<BrowserHost["serverReading"]> {
  /** Done once the latest asking has published, and any started while it ran. */
  readonly settled: () => Promise<void>;
}

export function serverReading<A>(
  read: () => Promise<A>,
  publish: (answer: A) => void,
  failed: (answer: A) => boolean,
): ServerReading {
  let following = false;
  /** Stops the wait for kb to be back; undefined while the last asking brought an answer. */
  let waiting: (() => void) | undefined;
  const stopWaiting = (): void => {
    waiting?.();
    waiting = undefined;
  };
  const latest = latestRead(read, (answer) => {
    publish(answer);
    if (!failed(answer)) stopWaiting();
    // One wait for as long as it fails: a reading kb refuses is asked again
    // when the connection opens, not over and over.
    else if (following) waiting ??= onReachable(() => void ask());
  });
  let asking = Promise.resolve();
  const ask = (): Promise<void> => {
    asking = latest();
    return asking;
  };
  const settled = async (): Promise<void> => {
    const current = asking;
    await current;
    if (current !== asking) await settled();
  };
  const follow = (): (() => void) => {
    following = true;
    const unsubscribe = subscribeManifest(() => void ask());
    return () => {
      following = false;
      unsubscribe();
      stopWaiting();
    };
  };
  return { ask, follow, settled };
}
