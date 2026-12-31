import { useSyncExternalStore } from "react";
import { browserHost } from "../host";
import { subscribeUiKernel } from "./plugins";
function subscribe(listener: () => void): () => void {
  const unsubscribeManifest = browserHost().subscribeManifest(listener);
  const unsubscribeKernel = subscribeUiKernel(listener);
  return () => {
    unsubscribeManifest();
    unsubscribeKernel();
  };
}

/** The page's catalog, re-read whenever the kernel or the server's list moves. */
export function usePageCatalog() {
  const { viewCatalog } = browserHost();
  return useSyncExternalStore(subscribe, viewCatalog, viewCatalog);
}
