import { CaretRightIcon, CopyIcon, PuzzlePieceIcon } from "@phosphor-icons/react";
import { kernelHosts } from "@kb/plugin";
import { Button, cn, copyText } from "@kb/ui-sdk";
import { useEffect, useRef } from "react";
import {
  agentBrief,
  fillsByPlugin,
  reachCode,
  reachOf,
  type AtlasPoint,
  type PointGroup,
} from "./model";
import { pluginName, servedModules, type AtlasReading } from "./use-atlas";

/** Where a point's readers run, as a person says it. */
const HOST_WORDS = {
  registry: "every surface",
  server: "the server",
  page: "the page",
} as const;

/** How many contributions a card names per plugin before it counts the rest. */
const NAMED = 6;

function Detail({ label, children }: { readonly label: string; readonly children: string }) {
  return (
    <div className="flex gap-3 text-label">
      <dt className="w-20 shrink-0 text-faint-foreground">{label}</dt>
      <dd className="min-w-0 text-muted-foreground">{children}</dd>
    </div>
  );
}

function PointCard({
  point,
  plugins,
}: {
  readonly point: AtlasPoint;
  readonly plugins: AtlasReading["plugins"];
}) {
  const nameOf = pluginName(plugins);
  const reach = reachOf(point, servedModules());
  const code = reachCode(point, reach);
  return (
    <div className="flex flex-col gap-3 px-3 pb-4 pl-11 pt-1">
      <p className="text-meta text-foreground/80">{point.about.summary}</p>
      <dl className="flex flex-col gap-1">
        <Detail label="Combined by">{point.spec.combine}</Detail>
        <Detail label="Runs in">
          {kernelHosts(point.spec)
            .map((host) => HOST_WORDS[host])
            .join(", ")}
        </Detail>
        <Detail label="Declared by">
          {point.declaredBy === null ? "kb" : nameOf(point.declaredBy)}
        </Detail>
      </dl>
      <div className="flex flex-col gap-1.5">
        <h4 className="text-label font-medium text-foreground/70">
          {point.fills.length === 0 ? "Nothing added yet" : "Added now"}
        </h4>
        {[...fillsByPlugin(point, nameOf)].map(([plugin, ids]) => (
          <p key={plugin} className="text-label text-muted-foreground">
            <span className="font-medium text-foreground/80">{plugin}</span>{" "}
            <span className="break-words">
              {ids.slice(0, NAMED).join(", ")}
              {ids.length > NAMED ? ` and ${ids.length - NAMED} more` : ""}
            </span>
          </p>
        ))}
      </div>
      <div className="flex flex-col gap-1.5">
        <h4 className="text-label font-medium text-foreground/70">From your own extension</h4>
        {code === null ? (
          <p className="text-label text-muted-foreground">
            Not reachable yet: only kb's own families can add here, because the extension SDK does
            not offer its key.
          </p>
        ) : (
          <pre className="whitespace-pre-wrap break-words rounded-md bg-foreground/[0.04] px-2.5 py-2 font-mono text-caption text-foreground/80">
            {code}
          </pre>
        )}
      </div>
      <div>
        <Button
          onClick={() =>
            void copyText(agentBrief(point, reach, nameOf), `${point.about.title} brief`)
          }
        >
          <span className="flex items-center gap-1.5">
            <CopyIcon size={12} />
            Copy for an agent
          </span>
        </Button>
      </div>
    </div>
  );
}

/**
 * The points as a list, each opening to its card in place. The same list is
 * the legend of a map and the whole of the dock.
 */
export function PointList({
  groups,
  numbers,
  plugins,
  shown,
  active,
  open,
  onHover,
  onOpen,
}: {
  readonly groups: readonly PointGroup[];
  /** The number each point on screen is marked with. */
  readonly numbers: ReadonlyMap<string, number>;
  readonly plugins: AtlasReading["plugins"];
  readonly shown: (point: string) => boolean;
  readonly active: string | null;
  readonly open: string | null;
  readonly onHover: (point: string | null) => void;
  readonly onOpen: (point: string | null) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  // Opened from the map, a point's row is brought to where it can be read.
  useEffect(() => {
    if (open === null) return;
    const row = list.current?.querySelector(`[data-atlas-point="${CSS.escape(open)}"]`);
    row?.scrollIntoView({ block: "nearest" });
  }, [open]);
  return (
    <div ref={list} className="flex flex-col gap-4 py-3">
      {groups
        .filter(({ points }) => points.length > 0)
        .map(({ title, points }) => (
          <section key={title} aria-label={title}>
            <h3 className="px-3 pb-1 text-label font-medium text-faint-foreground">{title}</h3>
            <ul>
              {points.map((point) => {
                const { name } = point;
                const opened = open === name;
                const number = numbers.get(name);
                const added = plugins.get(point.declaredBy ?? "")?.added === true;
                return (
                  <li
                    key={name}
                    data-atlas-point={name}
                    className={cn(
                      "transition-opacity duration-100",
                      opened && "bg-foreground/[0.03]",
                      !shown(name) && !opened && "opacity-35",
                    )}
                  >
                    <button
                      type="button"
                      aria-expanded={opened}
                      onMouseEnter={() => onHover(name)}
                      onMouseLeave={() => onHover(null)}
                      onClick={() => onOpen(opened ? null : name)}
                      className={cn(
                        "flex w-full items-center gap-3 px-3 py-1.5 text-left hover:bg-foreground/[0.04]",
                        active === name && "bg-foreground/[0.04]",
                      )}
                    >
                      <span
                        className={cn(
                          "flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-caption font-semibold tabular-nums",
                          number === undefined
                            ? "border border-dashed border-foreground/25"
                            : active === name || opened
                              ? "bg-primary text-primary-foreground"
                              : "bg-foreground text-background",
                        )}
                      >
                        {number}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5 text-meta font-medium text-foreground/85">
                          <span className="truncate">{point.about.title}</span>
                          {added ? (
                            <PuzzlePieceIcon
                              size={12}
                              weight="fill"
                              className="shrink-0 text-primary"
                              aria-label="Declared by your extension"
                            />
                          ) : null}
                        </span>
                        <span className="block truncate font-mono text-caption text-faint-foreground">
                          {name}
                        </span>
                      </span>
                      <span className="shrink-0 text-label tabular-nums text-faint-foreground">
                        {point.fills.length === 0 ? "open" : point.fills.length}
                      </span>
                      <CaretRightIcon
                        size={11}
                        className={cn(
                          "shrink-0 text-faint-foreground transition-transform duration-100",
                          opened && "rotate-90",
                        )}
                      />
                    </button>
                    {opened ? <PointCard point={point} plugins={plugins} /> : null}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
    </div>
  );
}
