import { logError } from "./log";

/** Words only a toast still has: the node they were written in, what of it they were to be, and what they are. */
export interface HeldText {
  readonly of: string;
  readonly what: "Text" | "Value" | "Document";
  readonly text: string;
}

/** The one thing a toast may offer to do about what it says. */
export interface ToastAction {
  readonly label: string;
  readonly run: () => void;
  /**
   * Words only this toast still has. It stays until it is pressed, and only a
   * newer one of the same thing of the same node takes its place, once no word
   * is lost by that.
   */
  readonly holds?: HeldText;
  /** Whether pressing it would still do what it says; the toast offers it only while it would. */
  readonly stands: () => boolean;
  /** Hear when `stands` may answer otherwise. */
  readonly subscribe: (listener: () => void) => () => void;
}

/**
 * The user-notification sink.
 *
 * `lib` is the UI's leaf zone and cannot reach the store that renders toasts —
 * and it is the only zone every caller of `toast()` can reach: `actions`,
 * `session` and `lib` have no `stores` row, and a surface has no `api` row, so
 * moving this onto `ui.store`'s surface would trade one breach for four. The
 * direction inverts instead: this module declares the sink, and
 * `stores/ui.store` registers itself when it loads, which is the direction
 * every other row of the matrix states.
 */
export type ToastSink = (
  message: string,
  kind: "error" | "info",
  action: ToastAction | undefined,
) => void;

let sink: ToastSink | null = null;

export function setToastSink(next: ToastSink): void {
  sink = next;
}

/**
 * Show `message` to the user: an `error`, what went wrong or was refused,
 * or `info`, what was done, with the `action` it offers. Loud rather than
 * silent with no sink: a dropped error toast is a real hole, so it is at
 * least visible in the console.
 */
export function toast(
  message: string,
  kind: "error" | "info" = "error",
  action?: ToastAction,
): void {
  if (sink === null) {
    logError("[kb/toast] no sink registered; message dropped:", message);
    return;
  }
  sink(message, kind, action);
}

/** What a rejection says to a person: an error's message, or whatever was thrown, as text. */
export function wordsOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
