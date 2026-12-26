import { CALL_STAGES } from "@kb/contracts";
import { rootPluginName } from "@kb/plugin";
import { cn } from "@kb/ui-sdk";
import type { ReactNode } from "react";
import type { Looking } from "./badge-layer";
import type { AtlasReading } from "./use-atlas";
import { fillsByPlugin, pointsAtStage, type AtlasPoint } from "./model";

/** Plugins a socket names before it counts the rest. */
const NAMED = 4;

const CHIP = "rounded-sm px-1.5 py-0.5 text-caption";

/** A plugin in a socket, and how many things it added; lit where it is the one asked about. */
function Plugged({
  label,
  count,
  asked,
}: {
  readonly label: string;
  readonly count: number;
  readonly asked: boolean;
}) {
  const many = count > 1 ? <span className="opacity-70"> {count}</span> : null;
  // Each state is an element of its own, so its text is measured on its own ground alone.
  return asked ? (
    <span className={cn(CHIP, "bg-primary text-primary-foreground")}>
      {label}
      {many}
    </span>
  ) : (
    <span className={cn(CHIP, "bg-foreground/[0.06] text-muted-foreground")}>
      {label}
      {many}
    </span>
  );
}

/** A point as a socket: what is plugged into it, or that it is open. */
function Socket({
  point,
  reading,
  shown,
  by,
  active,
  onHover,
  onPick,
}: Looking & { readonly point: AtlasPoint }) {
  const { name, about, fills } = point;
  const plugins = [...fillsByPlugin(point, by)];
  return (
    <button
      type="button"
      data-atlas-socket={name}
      onMouseEnter={() => onHover({ point: name })}
      onMouseLeave={() => onHover(null)}
      onClick={() => onPick(name)}
      className={cn(
        "flex w-full flex-col gap-1.5 rounded-lg border bg-background px-3 py-2.5 text-left -outline-offset-2 transition duration-100",
        fills.length === 0 ? "border-dashed border-foreground/25" : "border-foreground/15",
        active?.point === name && "border-primary bg-primary/5",
        !shown(point) && "opacity-35",
      )}
    >
      <span className="flex items-baseline justify-between gap-2">
        <span className="text-meta font-medium text-foreground">{about.title}</span>
        <span className="text-label tabular-nums text-faint-foreground">
          {fills.length === 0 ? "open" : fills.length}
        </span>
      </span>
      <span className="text-label text-muted-foreground">{about.summary}</span>
      {plugins.length === 0 ? null : (
        <span className="flex flex-wrap gap-1 pt-0.5">
          {plugins.slice(0, NAMED).map(([plugin, { length }]) => (
            <Plugged
              key={plugin}
              label={reading.labelOf(plugin)}
              count={length}
              asked={plugin === by}
            />
          ))}
          {plugins.length > NAMED ? (
            <span className="px-1 py-0.5 text-caption text-faint-foreground">
              and {plugins.length - NAMED} more
            </span>
          ) : null}
        </span>
      )}
    </button>
  );
}

function Band({
  title,
  line,
  children,
}: {
  readonly title: string;
  readonly line: string;
  readonly children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3">
      <div>
        <h3 className="text-ui font-semibold text-foreground">{title}</h3>
        <p className="text-meta text-muted-foreground">{line}</p>
      </div>
      {children}
    </section>
  );
}

/** Who holds a part now, in each host that has it, and how many others offer to. */
function heldBy(held: AtlasReading["roles"], { labelOf }: AtlasReading): string {
  const said = held.map(({ elected, candidates }) => {
    const holder = elected === null ? "nobody" : labelOf(rootPluginName(elected));
    return `${holder} now${candidates.length > 1 ? `, ${candidates.length} on offer` : ""}`;
  });
  return [...new Set(said)].join("; ");
}

const GRID = "grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-2.5";

/**
 * What cannot be seen: the way every call takes, whoever makes it, with each
 * point at the step it is asked; then the points every host reads; then the
 * parts of kb a plugin may stand in for.
 */
export function CallMap(props: Looking) {
  const { reading } = props;
  const socket = (point: AtlasPoint) => <Socket key={point.name} point={point} {...props} />;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-8 overflow-y-auto pb-10">
      <Band
        title="The way of a call"
        line="A click, a kb command, an agent's tool: all of them go through these steps."
      >
        <ol className="flex flex-col">
          {CALL_STAGES.map(({ id, title, line }, index) => (
            <li key={id} className="flex gap-4">
              <div className="flex w-5 shrink-0 flex-col items-center">
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-foreground text-caption font-semibold tabular-nums text-background">
                  {index + 1}
                </span>
                {index < CALL_STAGES.length - 1 ? (
                  <span className="w-px flex-1 bg-foreground/20" />
                ) : null}
              </div>
              <div className="flex min-w-0 flex-1 flex-wrap gap-x-6 gap-y-2 pb-6">
                <div className="w-44 shrink-0">
                  <h4 className="text-meta font-medium text-foreground">{title}</h4>
                  <p className="text-label text-muted-foreground">{line}</p>
                </div>
                <div className={cn("min-w-56 flex-1", GRID)}>
                  {pointsAtStage(reading.points, id).map(socket)}
                </div>
              </div>
            </li>
          ))}
        </ol>
      </Band>
      <Band
        title="Around a call"
        line="Said once by a plugin, and read by whichever part of kb needs it."
      >
        <div className={GRID}>
          {reading.points.filter(({ place }) => place.on === "around").map(socket)}
        </div>
      </Band>
      <Band
        title="Parts a plugin may stand in for"
        line="One provider at a time: a plugin you approve can take over from kb's own."
      >
        <ul className="flex flex-col divide-y divide-foreground/[0.06]">
          {[...Map.groupBy(reading.roles, ({ role }) => role)].map(([role, held]) => (
            <li key={role} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 py-2 text-meta">
              <span className="min-w-56 font-mono text-label text-muted-foreground">{role}</span>
              <span className="text-muted-foreground">{heldBy(held, reading)}</span>
            </li>
          ))}
        </ul>
      </Band>
    </div>
  );
}
