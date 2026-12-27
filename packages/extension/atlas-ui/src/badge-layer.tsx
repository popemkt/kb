import { cn } from "@kb/ui-sdk";
import { useMemo } from "react";
import { boxesOf, placeBadges, type Box, type Drawing, type Place } from "./marks";
import { fillAt, type AtlasPoint } from "./model";
import { POINT_NUMBER_PX, PointNumber } from "./point-number";
import type { AtlasReading } from "./use-atlas";

/** What every map is looked at through: whose additions are shown, and what is pointed at. */
export interface Looking {
  readonly reading: AtlasReading;
  /** Whether a point is one the reader asked for. */
  readonly shown: (point: AtlasPoint) => boolean;
  /** The one plugin whose additions are shown, or null for everyone's. */
  readonly by: string | null;
  readonly active: Place | null;
  /** Whether `active` is under the pointer, rather than the place left open. */
  readonly pointed: boolean;
  readonly onHover: (place: Place | null) => void;
  readonly onPick: (point: string) => void;
}

/** A box this tall holds its own label; a smaller one wears it underneath. */
const ROOMY = 180;

/** Who added the piece looked at and what it is called, or the name of the place alone. */
function Said({
  reading,
  place,
  box,
}: {
  readonly reading: AtlasReading;
  readonly place: Place;
  readonly box: Box;
}) {
  const point = reading.points.find(({ name }) => name === place.point);
  const fill = place.id === undefined ? undefined : fillAt(point, place.id);
  const below = box.height > ROOMY ? box.y + 8 : box.y + box.height + 4;
  return (
    <div
      className="absolute z-20 max-w-64 rounded-md bg-foreground px-2 py-1 text-label text-background shadow-lifted"
      style={{
        left: `clamp(4px, ${box.x + (box.height > ROOMY ? 8 : 0)}px, calc(100% - 14rem))`,
        top: `min(${below}px, calc(100% - 3rem))`,
      }}
    >
      {fill === undefined ? null : (
        <p className="font-medium">
          {fill.name === null ? "Added" : `${reading.nameOf(fill)}, added`} by{" "}
          {reading.labelOf(fill.plugin)}
        </p>
      )}
      <p className={cn(fill === undefined ? "font-medium" : "opacity-75")}>
        {point?.about.title ?? place.point}
      </p>
    </div>
  );
}

const styleOf = ({ x, y, width, height }: Box) => ({ left: x, top: y, width, height });

/**
 * What the atlas draws over a page: a number per point on screen, the pieces
 * the plugin asked about added, and the outline of what is looked at, with
 * who added it. It fills the box it is put in, takes no pointer but on its
 * numbers, and draws `drawing` at `scale`.
 */
export function BadgeLayer({
  drawing,
  scale,
  reading,
  shown,
  by,
  active,
  pointed,
  onHover,
  onPick,
}: Looking & { readonly drawing: Drawing; readonly scale: number }) {
  const { marks, pieces } = drawing;
  const badges = useMemo(() => placeBadges(marks, scale, POINT_NUMBER_PX), [marks, scale]);
  const points = useMemo(
    () => new Map(reading.points.map((point) => [point.name, point])),
    [reading.points],
  );
  const scaled = (box: Box): Box => ({
    x: box.x * scale,
    y: box.y * scale,
    width: box.width * scale,
    height: box.height * scale,
  });
  const lit = active === null ? [] : boxesOf(drawing, active).map(scaled);
  const mine =
    by === null
      ? []
      : pieces.filter(({ point, id }) => fillAt(points.get(point), id)?.plugin === by);
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden" data-atlas-badges="true">
      {mine.map(({ point, id, box }) => (
        <div
          key={`${point} ${id} ${box.x}:${box.y}`}
          data-atlas-mine={point}
          className="absolute rounded-sm bg-primary/15 ring-1 ring-inset ring-primary/60"
          style={styleOf(scaled(box))}
        />
      ))}
      {lit.map((box) => (
        <div
          key={`${box.x}:${box.y}:${box.width}`}
          className="absolute rounded-sm border-2 border-primary bg-primary/10"
          style={styleOf(box)}
        />
      ))}
      {active !== null && pointed && lit[0] !== undefined ? (
        <Said reading={reading} place={active} box={lit[0]} />
      ) : null}
      {badges.map(({ point: name, number, x, y }) => {
        const point = points.get(name);
        if (point === undefined || !shown(point)) return null;
        const looked = active?.point === name;
        return (
          <button
            key={name}
            type="button"
            aria-label={`${number}: ${point.about.title}`}
            data-atlas-badge={name}
            onMouseEnter={() => onHover({ point: name })}
            onMouseLeave={() => onHover(null)}
            onFocus={() => onHover({ point: name })}
            onBlur={() => onHover(null)}
            onClick={() => onPick(name)}
            style={{ left: x, top: y }}
            className={cn(
              "pointer-events-auto absolute rounded-full shadow-lifted ring-1 ring-background",
              looked && "z-10",
            )}
          >
            <PointNumber number={number} active={looked} />
          </button>
        );
      })}
    </div>
  );
}
