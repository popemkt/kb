/**
 * The header's word for the connection (DESIGN-UI.md → Shell → The header
 * says what the server is doing): a dot, and what the page says of its server.
 */
import { cn } from "@kb/ui-sdk";
import { type Connection, useConnection } from "@/stores/connection";
import { useGraphStore } from "@/stores/graph.store";
import { useUiStore } from "@/stores/ui.store";

const DOT: Record<Connection["tone"], string> = {
  idle: "bg-foreground/25",
  live: "bg-success",
  busy: "bg-warning",
  away: "bg-destructive",
};

/** Where the graph on screen came from. */
const LOAD_SOURCE: Record<"api" | "fixtures", string> = {
  api: "the kb server",
  fixtures: "sample data",
};

/**
 * One status region, on screen for as long as the header is, so a change of
 * its words is announced. A narrow header shows them unless all is well, on
 * up to two lines, since they give way before a button does. The revision,
 * the load source and the person the tab is verified as are diagnostics, not
 * status: they live in the tooltip.
 */
export function ConnectionNote() {
  const { tone, words } = useConnection();
  const person = useUiStore((s) => s.person);
  const rev = useGraphStore((s) => s.rev);
  const loadSource = useGraphStore((s) => s.loadSource);
  const source = loadSource === null ? "not loaded" : `from ${LOAD_SOURCE[loadSource]}`;
  const who = person ? ` · verified as ${person.name}` : "";
  return (
    <span
      role="status"
      className={cn(
        "flex shrink-0 items-center gap-1.5 text-label leading-tight text-faint-foreground narrow-header:min-w-0 narrow-header:shrink",
        tone === "live" && "narrow-header:sr-only",
      )}
      title={`Connection: ${words} · revision ${rev}, ${source}${who}`}
    >
      <span
        className={cn("kb-status-dot h-2 w-2 shrink-0 rounded-full", DOT[tone])}
        data-status={tone}
      />
      <span className="line-clamp-2">{words}</span>
    </span>
  );
}
