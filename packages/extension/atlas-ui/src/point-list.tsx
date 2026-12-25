import { CaretRightIcon, PuzzlePieceIcon } from "@phosphor-icons/react";
import { cn } from "@kb/ui-sdk";
import { useEffect, useRef } from "react";
import type { Place } from "./marks";
import type { AtlasPoint, PointGroup } from "./model";
import { PointCard, type CardActions } from "./point-card";
import { PointNumber } from "./point-number";
import type { AtlasReading } from "./use-atlas";

/**
 * The points as a list, each opening to its card in place. The same list is
 * the legend of a map and the whole of the dock.
 */
export function PointList({
  groups,
  numbers,
  reading,
  by,
  active,
  open,
  onOpen,
  ...actions
}: CardActions & {
  readonly groups: readonly PointGroup[];
  /** The number each point on screen is marked with; null for a map that numbers none. */
  readonly numbers: ReadonlyMap<string, number> | null;
  readonly reading: AtlasReading;
  /** The one plugin whose additions are counted, or null for everyone's. */
  readonly by: string | null;
  readonly active: Place | null;
  readonly open: string | null;
  readonly onOpen: (point: string | null) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const { onHover } = actions;
  // Opened from the map, a point's row is brought to where it can be read.
  useEffect(() => {
    if (open === null) return;
    const row = list.current?.querySelector(`[data-atlas-point="${CSS.escape(open)}"]`);
    row?.scrollIntoView({ block: "nearest" });
  }, [open]);
  const count = ({ fills }: AtlasPoint) =>
    by === null ? fills.length : fills.filter(({ plugin }) => plugin === by).length;
  return (
    <div ref={list} className="flex flex-col divide-y divide-foreground/[0.06]">
      {groups
        .filter(({ points }) => points.length > 0)
        .map(({ title, headed, points }) => (
          <section key={title} aria-label={title} className="py-2">
            {headed === true ? (
              <h3 className="px-3 pb-1 text-label font-medium text-faint-foreground">{title}</h3>
            ) : null}
            <ul>
              {points.map((point) => {
                const { name } = point;
                const opened = open === name;
                const number = numbers?.get(name);
                const looked = active?.point === name;
                return (
                  <li
                    key={name}
                    data-atlas-point={name}
                    className={cn(opened && "bg-foreground/[0.03]")}
                  >
                    <button
                      type="button"
                      aria-expanded={opened}
                      onMouseEnter={() => onHover({ point: name })}
                      onMouseLeave={() => onHover(null)}
                      onClick={() => onOpen(opened ? null : name)}
                      className={cn(
                        "flex w-full items-center gap-2.5 px-3 py-1.5 text-left -outline-offset-2 hover:bg-foreground/[0.04]",
                        looked && "bg-foreground/[0.04]",
                      )}
                    >
                      {number === undefined ? null : (
                        <PointNumber number={number} active={looked || opened} />
                      )}
                      <span className="flex min-w-0 flex-1 items-center gap-1.5 text-meta font-medium text-foreground/85">
                        <span className="truncate">{point.about.title}</span>
                        {reading.isAdded(point.declaredBy) ? (
                          <PuzzlePieceIcon
                            size={12}
                            weight="fill"
                            className="shrink-0 text-primary"
                            aria-label="Declared by your extension"
                          />
                        ) : null}
                      </span>
                      <span className="shrink-0 text-label tabular-nums text-faint-foreground">
                        {point.fills.length === 0 ? "open" : count(point)}
                      </span>
                      <CaretRightIcon
                        size={11}
                        className={cn(
                          "shrink-0 text-faint-foreground transition-transform duration-100",
                          opened && "rotate-90",
                        )}
                      />
                    </button>
                    {opened ? (
                      <PointCard
                        point={point}
                        reading={reading}
                        by={by}
                        onScreen={number !== undefined}
                        {...actions}
                      />
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
    </div>
  );
}
