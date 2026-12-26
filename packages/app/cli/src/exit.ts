/** What the command exits with (DESIGN.md → Surfaces → CLI). */

/** It did what it was asked. */
export const EXIT_OK = 0;

/** It could not. */
export const EXIT_FAILED = 1;

/** It was called wrong. */
export const EXIT_USAGE = 2;

/**
 * Its reader closed what it printed to, as `head` does once it has enough:
 * what a shell reports of any program that SIGPIPE ended, 128 and the
 * signal's 13.
 */
export const EXIT_CLOSED_OUTPUT = 141;
