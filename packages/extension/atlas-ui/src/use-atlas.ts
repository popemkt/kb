/** The atlas's data: the server's report and the page kernel's points, live. */
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  ExtensionReportSchema,
  isKbOrigin,
  orderedPoints,
  orderedRoles,
  servedHostModule,
  type ExtensionReport,
} from "@kb/contracts";
import {
  browserHost,
  invokeAction,
  PAGE_FAMILY_KERNEL,
  subscribeUiKernel,
  uiKernelReader,
} from "@kb/ui-sdk";
import { atlasPoints, type AtlasPoint } from "./model";

interface AtlasPlugin {
  readonly name: string;
  readonly label: string;
  /** Whether it is the person's own: a repository, linked or installed extension. */
  readonly added: boolean;
}

/** What a plugin is called: its extension's label, or kb where it is part of the shell. */
export function pluginName(plugins: AtlasReading["plugins"]): (plugin: string) => string {
  return (plugin) => (plugin === "core" ? "kb" : (plugins.get(plugin)?.label ?? "kb"));
}

export interface AtlasReading {
  readonly points: readonly AtlasPoint[];
  readonly roles: ExtensionReport["roles"];
  readonly plugins: ReadonlyMap<string, AtlasPlugin>;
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

/** What this page serves extensions: the modules an extension imports kb from. */
export function servedModules(): Readonly<Record<string, unknown>> {
  return Object.fromEntries(
    ["kb-ext-sdk", "kb-ext-sdk/page"].map((id) => [id, servedHostModule(id)]),
  );
}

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
  const page = useSyncExternalStore(subscribeUiKernel, pageHalf, pageHalf);
  return useMemo(() => {
    const report = server !== null && "report" in server ? server.report : null;
    return {
      points: atlasPoints([...(report?.points ?? []), ...page.points]),
      roles: [...(report?.roles ?? []), ...page.roles],
      plugins: new Map(
        (report?.extensions ?? [])
          .filter((row) => row.shadowed === undefined)
          .map(({ name, label, origin }) => [name, { name, label, added: !isKbOrigin(origin) }]),
      ),
      problem: server !== null && "problem" in server ? server.problem : null,
    };
  }, [server, page]);
}
