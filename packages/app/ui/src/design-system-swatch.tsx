import { lazy, Suspense } from "react";
import { DesignSystemPoint } from "@kb/appearance-kit";
import { contributionMark, pointMark, type PreviewSize, useContributions } from "@kb/ui-sdk";

/** A theme's card: loaded where a gallery first draws one, not with the page. */
const DesignSystemCard = lazy(() => import("./design-system-card"));

/** The system `id` as it is contributed now, or undefined: a preview draws nothing for one that is not. */
function useContributed(id: string) {
  return useContributions(DesignSystemPoint).find(({ value }) => value.key.id === id);
}

/**
 * A design system's swatch: a live sample, not a picture. It carries
 * `data-theme`, so the system's own sheet (the painter adds every
 * contributed one) paints its ground, ink, accent, face, radius and border,
 * in the page's light or dark. Nothing for a system nobody contributes now.
 */
export function DesignSystemSwatch({ id }: { readonly id: string }) {
  if (useContributed(id) === undefined) return null;
  return (
    <span
      data-theme={id}
      data-option-preview={id}
      className="flex shrink-0 items-center gap-1 rounded-md border border-border bg-background px-1 py-0.5 font-sans text-caption leading-none text-foreground"
    >
      Aa
      <span aria-hidden="true" className="size-1.5 rounded-full bg-primary" />
    </span>
  );
}

/** The design-system field's option preview, at either size (DESIGN-UI.md → Option previews). */
export function DesignSystemPreview({
  id,
  size,
}: {
  readonly id: string;
  readonly size: PreviewSize;
}) {
  const contributed = useContributed(id);
  if (contributed === undefined) return null;
  return (
    <span
      className="contents"
      {...pointMark(DesignSystemPoint)}
      {...contributionMark([DesignSystemPoint, contributed.id])}
    >
      {size === "chip" ? (
        <DesignSystemSwatch id={id} />
      ) : (
        <Suspense fallback={null}>
          <DesignSystemCard id={id} />
        </Suspense>
      )}
    </span>
  );
}
