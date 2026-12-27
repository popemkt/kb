/**
 * The repository extensions Backdrop Studio speaks of (DESIGN-UI.md →
 * Backdrop Studio → From plugins): the server's report (`extension.list`),
 * every row whose origin is not kb's own (`isKbOrigin`) is one, its own,
 * linked or installed. It follows the server (`BrowserHost.serverReading`),
 * so installing, trusting, switching or removing one is drawn.
 */
import { useEffect, useState } from "react";
import { ExtensionReportSchema, isKbOrigin, type ExtensionReportRow } from "@kb/contracts";
import { browserHost } from "@kb/ui-sdk";

export interface PluginExtensions {
  /** The repository extensions by name: a backdrop its family is one of these is a plugin's. */
  readonly rows: ReadonlyMap<string, ExtensionReportRow>;
  /**
   * The ones not trusted that have a page half, or whose reach is not known:
   * kb runs none of their code, so the backdrops they may bring are unknown
   * until a person trusts them.
   */
  readonly awaiting: readonly ExtensionReportRow[];
}

const NONE: PluginExtensions = { rows: new Map(), awaiting: [] };

/** The report's repository extensions; null where it cannot be read, as with no server to ask. */
async function readPluginExtensions(): Promise<PluginExtensions | null> {
  const receipt = await browserHost()
    .invoke("extension.list", {})
    .catch(() => null);
  if (receipt?.status !== "succeeded") return null;
  const parsed = ExtensionReportSchema.safeParse(receipt.output);
  if (!parsed.success) return null;
  const plugins = parsed.data.extensions.filter((row) => !isKbOrigin(row.origin));
  return {
    rows: new Map(plugins.map((row) => [row.name, row])),
    awaiting: plugins.filter((row) => row.trusted === false && row.reach?.page !== false),
  };
}

export { rootPluginName as familyOf } from "@kb/plugin";

/** Where the report says an extension comes from: what was installed, else its kind of folder. */
export function sourceOf(row: ExtensionReportRow): string {
  const { origin } = row;
  if (isKbOrigin(origin)) return row.source;
  if (origin.kind === "install") return origin.selection.original;
  if (origin.kind === "link") return `a folder linked in the ${origin.scope} scope`;
  return "this kb's own .kb/extensions";
}

export function usePluginExtensions(): PluginExtensions {
  const [read, setRead] = useState<PluginExtensions | null>(null);
  useEffect(() => {
    const report = browserHost().serverReading(
      readPluginExtensions,
      setRead,
      (next) => next === null,
    );
    void report.ask();
    return report.follow();
  }, []);
  return read ?? NONE;
}
