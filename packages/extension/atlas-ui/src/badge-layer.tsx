import { cn } from "@kb/ui-sdk";
import { useMemo } from "react";
import type { AtlasPoint } from "./model";
import { placeBadges, type Mark } from "./marks";

const BADGE_PX = 20;

/**
 * The numbers over a page: one badge per point on screen, and the outline of
 * the one looked at. It fills the box it is put in, takes no pointer but on
 * its badges, and draws `marks` at `scale`.
 */
export function BadgeLayer({
  marks,
  scale,
  points,
  shown,
  active,
  onHover,
  onPick,
}: {
  readonly marks: readonly Mark[];
  readonly scale: number;
  readonly points: ReadonlyMap<string, AtlasPoint>;
  /** Whether a point is one the reader asked for; the others are drawn faint. */
  readonly shown: (point: string) => boolean;
  readonly active: string | null;
  readonly onHover: (point: string | null) => void;
  readonly onPick: (point: string) => void;
}) {
  const badges = useMemo(() => placeBadges(marks, scale, BADGE_PX + 2), [marks, scale]);
  const outlined = marks.find(({ point }) => point === active);
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden" data-atlas-badges="true">
      {outlined?.boxes.map((box) => (
        <div
          key={`${box.x}:${box.y}:${box.width}`}
          className="absolute rounded-sm border-2 border-primary bg-primary/10"
          style={{
            left: box.x * scale,
            top: box.y * scale,
            width: box.width * scale,
            height: box.height * scale,
          }}
        />
      ))}
      {badges.map(({ point, number, x, y }) => {
        const title = points.get(point)?.about.title ?? point;
        return (
          <button
            key={point}
            type="button"
            aria-label={`${number}: ${title}`}
            title={title}
            data-atlas-badge={point}
            onMouseEnter={() => onHover(point)}
            onMouseLeave={() => onHover(null)}
            onFocus={() => onHover(point)}
            onBlur={() => onHover(null)}
            onClick={() => onPick(point)}
            style={{ left: x + 2, top: y + 2, width: BADGE_PX, height: BADGE_PX }}
            className={cn(
              "pointer-events-auto absolute flex items-center justify-center rounded-full text-caption font-semibold tabular-nums shadow-lifted ring-1 ring-background transition-opacity duration-100",
              point === active
                ? "z-10 bg-primary text-primary-foreground"
                : "bg-foreground text-background",
              !shown(point) && "opacity-25",
            )}
          >
            {number}
          </button>
        );
      })}
    </div>
  );
}
