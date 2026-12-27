import { useContext, useMemo, useSyncExternalStore } from "react";
import type { Contribution } from "@kb/plugin";
import { BrowserHostService, type BrowserHost } from "../host";
import {
  currentService,
  NOOP_SUBSCRIBE,
  pointReader,
  subscribeUiKernel,
  ViewSnapshotContext,
  type ViewSnapshot,
} from "./plugins.ts";
import { ViewPoint, type ProvidedView } from "./view-point.ts";

const EMPTY_SNAPSHOT: ViewSnapshot = { views: [], catalog: null };
const readViews = pointReader(ViewPoint);

let manifestGen = 0;
let cachedViews: readonly Contribution<ProvidedView>[] | null = null;
let cachedHost: BrowserHost | undefined;
let cachedGen = -1;
let cached: ViewSnapshot | null = null;

/**
 * Returns the same `ViewSnapshot` object until `ViewPoint` contributions, the
 * `BrowserHost` service, or the server manifest generation changes — even if a
 * test host's `viewCatalog()` returns a fresh object per call.
 */
function readLiveSnapshot(): ViewSnapshot {
  const views = readViews();
  const host = currentService(BrowserHostService);
  if (
    cached !== null &&
    cachedViews === views &&
    cachedHost === host &&
    cachedGen === manifestGen
  ) {
    return cached;
  }
  cachedViews = views;
  cachedHost = host;
  cachedGen = manifestGen;
  cached = { views, catalog: host?.viewCatalog() ?? null };
  return cached;
}

function subscribeLiveSnapshot(listener: () => void): () => void {
  const unsubKernel = subscribeUiKernel(listener);
  const unsubManifest = currentService(BrowserHostService)?.subscribeManifest(() => {
    manifestGen += 1;
    listener();
  });
  return () => {
    unsubKernel();
    unsubManifest?.();
  };
}

/**
 * The current `ViewPoint` contributions and host `KeyCatalog` as one
 * referentially-stable snapshot. Inside a `ViewSlot`, it reads the boundary's
 * shared context with zero kernel or manifest subscriptions; at the boundary
 * (or outside any slot, unless `skip` is true), it subscribes once to both the
 * UI kernel and the host's manifest.
 */
export function useViewSnapshot(skip = false): ViewSnapshot {
  const outer = useContext(ViewSnapshotContext);
  const read = useMemo(
    () => (skip ? () => EMPTY_SNAPSHOT : outer !== null ? () => outer : readLiveSnapshot),
    [skip, outer],
  );
  return useSyncExternalStore(
    skip || outer !== null ? NOOP_SUBSCRIBE : subscribeLiveSnapshot,
    read,
    read,
  );
}
