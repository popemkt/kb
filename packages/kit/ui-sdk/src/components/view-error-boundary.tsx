import { Component, useEffect, type ErrorInfo, type ReactNode } from "react";
import { cn } from "../lib/cn";
import { RetryableError } from "../lib/kept-load";
import { logError } from "../lib/log";
import { isMissingChunk, type MissingChunk, missingChunk, onServerBack } from "../lib/stale-build";

export interface ViewErrorProps {
  title?: string;
  message?: string;
  onRetry?: () => void;
  className?: string;
}

/** Recovery UI for a crashed lazy view — keeps surrounding chrome usable. */
export function ViewError({
  title = "This view crashed",
  message = "Something went wrong while rendering. The rest of kb is still available.",
  onRetry,
  className,
}: ViewErrorProps) {
  return (
    <div
      role="alert"
      data-testid="view-error"
      className={cn("flex h-full min-h-0 flex-col items-start justify-center gap-3 p-6", className)}
    >
      <h2 className="text-ui font-medium text-foreground">{title}</h2>
      <p className="max-w-md text-ui text-faint-foreground">{message}</p>
      {onRetry ? (
        <button
          type="button"
          data-testid="view-error-retry"
          onClick={onRetry}
          className="rounded-md border border-foreground/10 bg-foreground/[0.04] px-3 py-1.5 text-meta text-muted-foreground transition-colors hover:bg-foreground/[0.08] hover:text-foreground"
        >
          Try again
        </button>
      ) : null}
    </div>
  );
}

/** What a place says while kb, which has what goes in it, is away. */
export function ServerAway({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <ViewError
      title="kb is not reachable"
      message="This page opens when kb is back."
      onRetry={onRetry}
    />
  );
}

interface ViewErrorBoundaryProps {
  children: ReactNode;
  /** Reset error state when this key changes (e.g. route id). */
  resetKey?: string;
  title?: string;
  /**
   * What stands in the view's place while it cannot be drawn, whatever the
   * reason; `null` is nothing. Without it, the place says why.
   */
  fallback?: ReactNode;
  /** A provider failure is reported by its role consumer. */
  onError?: (error: Error) => void;
  /** Hear that the server was not there to send the view's chunk, for who would not wait until it is. */
  onAway?: (() => void) | undefined;
}

interface ViewErrorBoundaryState {
  error: Error | null;
  /** What the error says, when it is a chunk that did not arrive (`asking` until that is known). */
  chunk: MissingChunk | "asking";
  /** Last `resetKey` folded into state, so a change to it clears the error. */
  resetKey: string | undefined;
}

/** What stands in a view's place while whether its chunk can still arrive is asked. */
const ASKING = <div aria-busy="true" data-view-pending="true" className="h-full min-h-6" />;

/** What stands in for a view whose chunk the server was not there to send; the view is drawn again once it is back. */
function UntilServerBack({
  onBack,
  children,
}: {
  readonly onBack: () => void;
  readonly children: ReactNode;
}) {
  useEffect(() => onServerBack(onBack), [onBack]);
  return children;
}

function renderError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause), { cause });
}

/**
 * Localized boundary for a lazily loaded view's chunk.
 * Shell chrome (sidebar, header, palette) stays outside this tree.
 */
export class ViewErrorBoundary extends Component<ViewErrorBoundaryProps, ViewErrorBoundaryState> {
  override state: ViewErrorBoundaryState = { error: null, chunk: "failed", resetKey: undefined };

  static getDerivedStateFromError(cause: unknown): Pick<ViewErrorBoundaryState, "error" | "chunk"> {
    const error = renderError(cause);
    return { error, chunk: isMissingChunk(error) ? "asking" : "failed" };
  }

  static getDerivedStateFromProps(
    props: ViewErrorBoundaryProps,
    state: ViewErrorBoundaryState,
  ): ViewErrorBoundaryState | null {
    if (props.resetKey === state.resetKey) return null;
    return { error: null, chunk: "failed", resetKey: props.resetKey };
  }

  override componentDidCatch(cause: unknown, info: ErrorInfo): void {
    const error = renderError(cause);
    const report = (): void => {
      logError("ViewErrorBoundary caught", error, info.componentStack);
      this.props.onError?.(error);
    };
    if (!isMissingChunk(error)) {
      report();
      return;
    }
    // A chunk that did not arrive is not a crash while the server is away
    // (the view waits for it), nor when it is of a build the server no longer
    // keeps (the page reloads into the new one, `lib/stale-build`). When this
    // build was reloaded for already, the failure is shown as one.
    void missingChunk(error).then((chunk) => {
      // The server was away, not the chunk: whoever draws the view next asks for it again.
      if (chunk === "unreachable" && error instanceof RetryableError) error.retry();
      if (this.state.error !== error) return;
      this.setState({ chunk });
      if (chunk === "unreachable") this.props.onAway?.();
      if (chunk === "failed") report();
    });
  }

  private retry = (): void => {
    // A failure that knows how to be tried again (a chunk that did not
    // arrive) is told first, so the render below asks again.
    const { error } = this.state;
    if (error instanceof RetryableError) error.retry();
    this.setState({ error: null, chunk: "failed" });
  };

  /** The place's own words for why the view is not in it. */
  private why({ message }: Error, chunk: ViewErrorBoundaryState["chunk"]): ReactNode {
    if (chunk === "asking") return ASKING;
    if (chunk === "updating")
      return (
        <ViewError
          title="kb was updated"
          message="This view opens in the new version once your edits are saved."
        />
      );
    if (chunk === "unreachable") return <ServerAway onRetry={this.retry} />;
    return (
      <ViewError title={this.props.title} message={message || undefined} onRetry={this.retry} />
    );
  }

  override render(): ReactNode {
    const { error, chunk } = this.state;
    if (error === null) return this.props.children;
    const { fallback = this.why(error, chunk) } = this.props;
    if (chunk !== "unreachable") return fallback;
    return <UntilServerBack onBack={this.retry}>{fallback}</UntilServerBack>;
  }
}
