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
      problem: server !== null && "problem" in server ? server.problem : null,
    };
  }, [server, page, schema]);
}
