/**
 * What the server says it loaded: its `kb.manifest`, read once a server
 * answers and again when the server stands at another one
 * (DESIGN-UI.md → Delivery, "Asked early, and once") or the page changed it.
 * The page follows it twice: its view catalog is the server's
 * (`lib/view-catalog.ts`), and its extensions are the ones the server
 * reports (`ui-plugins.ts`).
 *
 * Until a server answers — a page on its demo graph, or before the manifest
 * arrives — there is no manifest, and each reader falls back to the page
 * being its own server.
 */
import type { DecidedEntry, ExtensionRow } from "@kb/contracts";
import { kbManifestDef } from "@kb/operations";
import type { ViewCatalogEntry } from "@kb/views";
import { postAction } from "@/api/action";
import { logWarn } from "@kb/ui-sdk";
import { latestRead } from "@/lib/latest-read";

/** The part of `kb.manifest` the page follows. */
export interface ServedManifest {
  readonly root?: string;
  readonly trusted?: readonly string[];
  readonly actions?: readonly DecidedEntry[];
  readonly views: readonly ViewCatalogEntry[];
  readonly extensions: readonly ExtensionRow[];
}

let served: ServedManifest | null = null;
/** Which manifest {@link served} is, as the server named it; undefined when it named none, or the last read failed. */
let version: string | undefined;
const listeners = new Set<() => void>();

/** The server's manifest now; null while no server has answered. */
export function servedManifest(): ServedManifest | null {
  return served;
}

/**
 * Whether the server lists the action `id` as one that only reads. One it
 * does not list, and any while no manifest was read, is taken for a write.
 */
export function servedAsRead(id: string): boolean {
  return served?.actions?.find((action) => action.id === id)?.mode.kind === "read";
}

/** Called whenever the server's manifest is read again. */
export function subscribeManifest(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Record what the server answered, and tell the readers. */
function setServedManifest(next: ServedManifest): void {
  served = next;
  for (const listener of listeners) listener();
}

/**
 * What the server answered when asked for its manifest: the part the page
 * follows and which manifest that is, or why there is none.
 */
export type ManifestRead =
  | { readonly manifest: ServedManifest; readonly version?: string | undefined }
  | { readonly problem: string };

/**
 * Ask the server what it loaded, without following the answer or saying
 * anything about it yet. The boot asks this beside the graph, and only
 * once the graph came does it follow the answer, or log why there is none
 * ({@link loadManifest}); without a graph, the read is dropped unheard
 * (`components/App.tsx`). The page draws no form from an action's schema, so
 * it asks for none (`schemas`).
 */
export async function readManifest(): Promise<ManifestRead> {
  const response = await postAction({ id: kbManifestDef.id, input: { schemas: false } }).catch(
    (error: unknown) => ({ unreachable: String(error) }) as const,
  );
  if ("unreachable" in response)
    return { problem: `kb.manifest unreachable: ${response.unreachable}` };
  if (response.status !== "succeeded")
    return { problem: `kb.manifest failed: ${response.message}` };
  const manifest = kbManifestDef.outputSchema.safeParse(response.output);
  if (!manifest.success) {
    return { problem: `kb.manifest answered in another shape: ${manifest.error.message}` };
  }
  return { manifest: manifest.data, version: response.manifest };
}

/**
 * Follow `read`, a manifest {@link readManifest} asked for (a fresh ask by
 * default). A server that could not answer leaves the page as it was, and
 * says so in the log; it never fails the boot.
 */
export const loadManifest = latestRead(
  (read: Promise<ManifestRead> = readManifest()) => read,
  (answered) => {
    if ("problem" in answered) {
      logWarn(`[kb/manifest] ${answered.problem}`);
      version = undefined;
      // Keep the last catalog for display, but an unreadable approval ledger
      // cannot continue authorizing stored replacements.
      if (served !== null) setServedManifest({ ...served, trusted: undefined });
    } else {
      version = answered.version;
      setServedManifest(answered.manifest);
    }
  },
);

/**
 * The server stands at the manifest it names `current`: read it, unless it
 * is the one the page holds. One the server gives no name is read whenever
 * it is told of.
 */
export async function followManifest(current: string | undefined): Promise<void> {
  if (current === undefined || current !== version) await loadManifest();
}
