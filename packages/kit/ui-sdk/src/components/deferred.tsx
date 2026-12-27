// oxlint-disable-next-line no-restricted-imports -- the one lazy the rest are made of: a new one for each load
import { lazy as lazyOf, type FunctionComponent, type ReactNode } from "react";
import { keptLoad } from "../lib/kept-load";
import { LazyPart } from "./lazy-part";

/**
 * A component whose code loads the first time it is drawn, suspending
 * whoever draws it: `React.lazy`, but for a load that fails. React keeps the
 * first failure for good; this one's is a kept load (`lib/kept-load`), so
 * the boundary over it can ask for the code again, and what is drawn is a
 * `React.lazy` of the load that stands. `React.lazy` itself is refused by
 * lint (`.oxlintrc.json`).
 */
export function lazy<C extends FunctionComponent<never>>(
  load: () => Promise<{ readonly default: C }>,
): C;
export function lazy<P extends object>(
  load: () => Promise<{ readonly default: FunctionComponent<P> }>,
): FunctionComponent<P> {
  const kept = keptLoad(load);
  let drawn: { readonly of: Promise<unknown>; readonly Loaded: FunctionComponent<P> } | null = null;
  return function Lazy(props: P) {
    const asked = kept.load();
    if (drawn?.of !== asked) drawn = { of: asked, Loaded: lazyOf(() => asked) };
    return <drawn.Loaded {...props} />;
  };
}

/** What a deferred component draws while its code loads. */
interface DeferredOptions {
  /** Drawn in its place until it has loaded (none, nothing). */
  readonly fallback?: ReactNode;
  /** The class of a box drawn at once around it, for a slot that counts what it was handed. */
  readonly frame?: string;
}

/**
 * A {@link LazyPart} as a component of its own, so the page's eager bundle
 * carries none of it until a page shows it (DESIGN-UI.md → Delivery): a
 * theme's art, or a kit part only some surfaces draw. The kit's barrel is the
 * page's host module, so every part it exports is in that bundle; a part it
 * exports deferred costs it only this.
 */
export function deferred<P extends object>(
  load: () => Promise<FunctionComponent<P>>,
  { frame, fallback = null }: DeferredOptions = {},
): FunctionComponent<P> {
  const Loaded = lazy(() => load().then((Component) => ({ default: Component })));
  function Deferred(props: P) {
    if (frame === undefined)
      return (
        <LazyPart fallback={fallback}>
          <Loaded {...props} />
        </LazyPart>
      );
    const pending = (
      <div className={frame} data-deferred-pending="">
        {fallback}
      </div>
    );
    return (
      <LazyPart fallback={pending}>
        <div className={frame}>
          <Loaded {...props} />
        </div>
      </LazyPart>
    );
  }
  return Deferred;
}
