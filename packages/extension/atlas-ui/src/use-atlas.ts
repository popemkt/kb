/** The atlas's data: the server's report and the page kernel's points, live. */
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  ExtensionReportSchema,
  isKbOrigin,
  orderedPoints,
  orderedRoles,
  type ExtensionReport,
} from "@kb/contracts";
import {
  browserHost,
  invokeAction,
  nameIn,
  PAGE_FAMILY_KERNEL,
  subscribeUiKernel,
  uiKernelReader,
  useSchema,
} from "@kb/ui-sdk";
import { atlasPoints, fillName, SHELL, type AtlasPoint, type Fill } from "./model";

export interface AtlasReading {
  readonly points: readonly AtlasPoint[];
  readonly roles: ExtensionReport["roles"];
  /** What a plugin is called: its extension's label, or kb where it is part of the shell. */
  readonly labelOf: (plugin: string) => string;
  /** What a plugin is for, as its declaration says it. */
  readonly aboutOf: (plugin: string) => string | undefined;
  /** What a person calls a contribution. */
  readonly nameOf: (fill: Fill) => string;
  /** Whether a plugin is the person's own: a repository, linked or installed extension. */
  readonly isAdded: (plugin: string | null) => boolean;
  /** What this page serves extensions, by specifier: where the key of a point is; empty until read. */
  readonly served: Readonly<Record<string, unknown>>;
  /** Why the server's half is missing, when it is. */
  readonly problem: string | null;
}

type Server = { readonly report: ExtensionReport } | { readonly problem: string } | null;

async function readServer(): Promise<Server> {
  const receipt = await invokeAction("extension.list");
  if (receipt.status === "failed") return { problem: receipt.message };
  const parsed = ExtensionReportSchema.safeParse(receipt.output);
  return parsed.success ? { report: parsed.data } : { problem: parsed.error.message };
}

const NOTHING_SERVED: AtlasReading["served"] = {};

// GAP [[01MAMF2K3HRTV0MBSWH2YYKBJN]] a point is read from the kernels, not from a node.
/** The page kernel's own points and roles, read once for each version of it. */
const readPage = () => ({
  version: uiKernelReader.version(),
  points: orderedPoints([PAGE_FAMILY_KERNEL]),
  roles: orderedRoles([PAGE_FAMILY_KERNEL]),
});
let pageRead: ReturnType<typeof readPage> | null = null;
function pageHalf(): ReturnType<typeof readPage> {
  if (pageRead?.version !== uiKernelReader.version()) pageRead = readPage();
  return pageRead;
}

export function useAtlas(): AtlasReading {
  const [server, setServer] = useState<Server>(null);
  const [served, setServed] = useState(NOTHING_SERVED);
  useEffect(() => {
    let live = true;
    const read = async () => {
      const next = await readServer().catch((error: unknown) => ({ problem: String(error) }));
      if (live) setServer(next);
    };
    void read();
    const unsubscribe = browserHost().subscribeManifest(() => void read());
    return () => {
      live = false;
      unsubscribe();
    };
  }, []);
  useEffect(() => {
    let live = true;
    const read = async () => {
      // A chunk that does not arrive is the page's to say (`lib/stale-build`).
      const next = await browserHost()
        .servedModules()
        .catch(() => NOTHING_SERVED);
      if (live) setServed(next);
    };
    void read();
    return () => {
      live = false;
    };
  }, []);
  const page = useSyncExternalStore(subscribeUiKernel, pageHalf, pageHalf);
  const schema = useSchema();
  return useMemo(() => {
    const report = server !== null && "report" in server ? server.report : null;
    const extensions = new Map(
      (report?.extensions ?? [])
        .filter(({ name, shadowed }) => shadowed === undefined && name !== SHELL)
        .map((row) => [row.name, row]),
    );
    return {
      points: atlasPoints([...(report?.points ?? []), ...page.points], (name) =>
        extensions.has(name),
      ),
      roles: [...(report?.roles ?? []), ...page.roles],
      labelOf: (plugin) => extensions.get(plugin)?.label ?? "kb",
      aboutOf: (plugin) =>
        plugin === SHELL
          ? "The app itself: the page, its shell and its own actions."
          : extensions.get(plugin)?.manifest?.description,
      nameOf: (fill) => fillName(fill, (id) => (schema.has(id) ? nameIn(schema, id) : undefined)),
      isAdded: (plugin) => {
        const row = extensions.get(plugin ?? SHELL);
        return row !== undefined && !isKbOrigin(row.origin);
      },
      served,
      problem: server !== null && "problem" in server ? server.problem : null,
    };
  }, [server, page, schema, served]);
}
