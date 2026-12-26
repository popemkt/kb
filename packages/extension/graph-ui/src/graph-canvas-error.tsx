import { Component, type ErrorInfo, type ReactNode } from "react";
import { Button, logError, WorkspaceState } from "@kb/ui-sdk";

interface GraphCanvasErrorBoundaryProps {
  children: ReactNode;
  /** Reset when renderer / perspective changes. */
  resetKey?: string;
}

interface GraphCanvasErrorBoundaryState {
  error: Error | null;
  /** Last `resetKey` folded into state, so a change to it clears the error. */
  resetKey: string | undefined;
}

/**
 * In-canvas error state (r10 §2 row 10 / task 16c): a thrown renderer draws a
 * message *inside* the canvas frame and leaves page chrome interactive.
 */
export class GraphCanvasErrorBoundary extends Component<
  GraphCanvasErrorBoundaryProps,
  GraphCanvasErrorBoundaryState
> {
  override state: GraphCanvasErrorBoundaryState = { error: null, resetKey: undefined };

  static getDerivedStateFromError(error: Error): Pick<GraphCanvasErrorBoundaryState, "error"> {
    return { error };
  }

  static getDerivedStateFromProps(
    props: GraphCanvasErrorBoundaryProps,
    state: GraphCanvasErrorBoundaryState,
  ): GraphCanvasErrorBoundaryState | null {
    if (props.resetKey === state.resetKey) return null;
    return { error: null, resetKey: props.resetKey };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    logError("GraphCanvasErrorBoundary caught", error, info.componentStack);
  }

  private retry = (): void => {
    this.setState({ error: null });
  };

  override render(): ReactNode {
    if (this.state.error) {
      return (
        <GraphCanvasError
          message={this.state.error.message || "Unknown renderer error"}
          onRetry={this.retry}
        />
      );
    }
    return this.props.children;
  }
}

/** A graph that cannot draw, said where its picture would be, as an empty one is. */
export function GraphCanvasError({
  message,
  onRetry,
  title = "Graph rendering error",
}: {
  message: string;
  onRetry?: () => void;
  title?: string;
}) {
  return (
    <div role="alert" data-testid="graph-canvas-error" className="h-full">
      <WorkspaceState title={title} description={message}>
        {onRetry ? (
          <Button data-testid="graph-canvas-error-retry" onClick={onRetry}>
            Try again
          </Button>
        ) : null}
      </WorkspaceState>
    </div>
  );
}
