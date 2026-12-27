import { act } from "react";

/**
 * How long a wait for the page may take: half of what the runner gives a
 * test (`vite.config.ts`), so the wait fails first and says what never came.
 */
export const WAIT_MS = 30_000;

/** Let the page work, inside act, until `ready` holds; one that never does fails, naming it. */
export async function until(ready: () => boolean): Promise<void> {
  const deadline = Date.now() + WAIT_MS;
  while (!ready()) {
    if (Date.now() > deadline) throw new Error(`not in ${WAIT_MS} ms: ${String(ready)}`);
    // oxlint-disable-next-line no-await-in-loop -- each step waits for the last
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
}
