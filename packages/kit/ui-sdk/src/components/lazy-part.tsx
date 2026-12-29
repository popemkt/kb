import { Suspense, useState, type ReactNode } from "react";
import { isMissingChunk } from "../lib/stale-build";
import { ViewErrorBoundary } from "./view-error-boundary";

/**
 * A part of a page whose code loads when it is first drawn: `fallback`
 * (nothing, by default) stands in its place until the code has arrived, for
 * as long as the server is away. So the page around it stays as it is; only
 * a view has the place to say what is missing (`ViewErrorBoundary`). A part a
 * person asked for with a press is not to appear by itself later: who opened
 * it hears that the server is away (`onAway`), to say so and let it go. A part
 * that crashes is its view's crash, and goes to the boundary over it.
 */
export function LazyPart({
  fallback = null,
  onAway,
  children,
}: {
  readonly fallback?: ReactNode;
  readonly onAway?: () => void;
  readonly children: ReactNode;
}) {
  const [crash, setCrash] = useState<Error | null>(null);
  if (crash !== null) throw crash;
  return (
    <ViewErrorBoundary
      fallback={fallback}
      onAway={onAway}
      onError={(error) => {
        if (!isMissingChunk(error)) setCrash(error);
      }}
    >
      <Suspense fallback={fallback}>{children}</Suspense>
    </ViewErrorBoundary>
  );
}
