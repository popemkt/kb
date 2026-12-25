import { ATLAS_PATH, type AtlasParams, atlasPath, NOBODY } from "@kb/atlas";
import {
  cn,
  EnumSelect,
  IconButton,
  replacePath,
  RoutePoint,
  SearchField,
  useContributions,
  type ViewProps,
  WorkspaceState,
} from "@kb/ui-sdk";
import { CrosshairSimpleIcon, CursorClickIcon, PuzzlePieceIcon } from "@phosphor-icons/react";
import { useCallback, useMemo, useState } from "react";
import type { Looking } from "./badge-layer";
import { CallMap } from "./call-map";
import { useNumbered } from "./marks";
import { answers, mapGroups, wholeLegend, type AtlasPoint, type MapName } from "./model";
import { PointList } from "./point-list";
import { Twin, TWIN_WINDOW } from "./twin";
import { useAtlas, type AtlasReading } from "./use-atlas";
import { useHovered } from "./use-hovered";

const MAPS: readonly { readonly id: MapName; readonly label: string }[] = [
  { id: "page", label: "On the page" },
  { id: "call", label: "Behind the page" },
];

const HOME = "/";
const EVERYONE = "";

function Tab({
  pressed,
  onClick,
  children,
}: {
  readonly pressed: boolean;
  readonly onClick: () => void;
  readonly children: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        "rounded-md px-2.5 py-1 text-meta transition-colors duration-100",
        pressed
          ? "bg-foreground/[0.08] font-medium text-foreground/85"
          : "text-muted-foreground hover:bg-foreground/[0.04]",
      )}
    >
      {children}
    </button>
  );
}

/** The pages the copy can be sent to, home first: every route that says where it opens. */
function useScenes(): readonly { readonly path: string; readonly label: string }[] {
  const routes = useContributions(RoutePoint);
  return useMemo(
    () =>
      routes
        .flatMap(({ value: { entry, view } }) =>
          entry === undefined || entry === ATLAS_PATH ? [] : [{ path: entry, label: view.label }],
        )
        .toSorted((a, b) => Number(b.path === HOME) - Number(a.path === HOME)),
    [routes],
  );
}

/** What a press in the copy does: open the place it is on, or what it does in kb. */
const PRESSES = [
  { use: false, label: "Point at anything to see who added it", icon: CrosshairSimpleIcon },
  { use: true, label: "Use kb here (changes are saved)", icon: CursorClickIcon },
] as const;

/** Where the copy goes next, and what a press in it does. */
function SceneBar({
  scene,
  onScene,
  using,
  onUsing,
}: {
  readonly scene: string;
  readonly onScene: (scene: { readonly path: string }) => void;
  readonly using: boolean;
  readonly onUsing: (using: boolean) => void;
}) {
  const scenes = useScenes();
  return (
    <div className="flex flex-wrap items-center gap-1">
      {scenes.map(({ path, label }) => (
        <Tab key={path} pressed={!using && scene === path} onClick={() => onScene({ path })}>
          {label}
        </Tab>
      ))}
      <div role="group" aria-label="What a click does" className="ml-auto flex gap-1">
        {PRESSES.map(({ use, label, icon }) => (
          <IconButton
            key={label}
            label={label}
            icon={icon}
            size="md"
            aria-pressed={using === use}
            onClick={() => onUsing(use)}
          />
        ))}
      </div>
    </div>
  );
}

/** Whose additions to show, and in how many places each has some: every plugin's, one's, or none's. */
function useChoices({ points, labelOf, aboutOf, isAdded }: AtlasReading) {
  return useMemo(() => {
    const places = Map.groupBy(
      points.flatMap(({ fills }) => [...new Set(fills.map(({ plugin }) => plugin))]),
      (plugin) => plugin,
    );
    const open = points.filter(({ fills }) => fills.length === 0).length;
    return [
      { value: EVERYONE, label: "All plugins", note: `${points.length}` },
      { value: NOBODY, label: "Still open", note: `${open}` },
      ...[...places]
        .map(([plugin, { length }]) => ({
          value: plugin,
          label: labelOf(plugin),
          note: `${length}`,
          ...(aboutOf(plugin) === undefined ? {} : { hint: aboutOf(plugin) }),
          ...(isAdded(plugin)
            ? { glyph: <PuzzlePieceIcon size={12} weight="fill" className="text-primary" /> }
            : {}),
        }))
        .toSorted(
          (a, b) =>
            Number(isAdded(b.value)) - Number(isAdded(a.value)) || a.label.localeCompare(b.label),
        ),
    ];
  }, [points, labelOf, aboutOf, isAdded]);
}

/** The atlas's two maps to choose from, and whose additions to show on either. */
function Header({
  map,
  onMap,
  by,
  onBy,
  reading,
}: {
  readonly map: MapName;
  readonly onMap: (map: MapName) => void;
  readonly by: string | undefined;
  readonly onBy: (by: string | undefined) => void;
  readonly reading: AtlasReading;
}) {
  const choices = useChoices(reading);
  return (
    <header className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h1 className="kb-display text-title font-semibold text-foreground/90">Atlas</h1>
        <div className="flex gap-1">
          {MAPS.map(({ id, label }) => (
            <Tab key={id} pressed={map === id} onClick={() => onMap(id)}>
              {label}
            </Tab>
          ))}
        </div>
        <label className="ml-auto flex items-center gap-1.5 max-lg:ml-0" title="Added by">
          <PuzzlePieceIcon size={14} className="text-faint-foreground" aria-label="Added by" />
          <EnumSelect
            value={by ?? EVERYONE}
            options={choices}
            onChange={(value) => onBy(value === EVERYONE ? undefined : value)}
            className="max-w-48 rounded-md border border-border bg-background px-2 py-1 text-meta text-foreground"
          />
        </label>
      </div>
      {reading.problem === null ? null : (
        <p role="alert" className="text-meta text-destructive">
          The server&apos;s half is missing: {reading.problem}
        </p>
      )}
    </header>
  );
}

/** Whether `point` is among those `by` asks for. */
const shownFor =
  (by: string | undefined) =>
  ({ fills }: AtlasPoint): boolean => {
    if (by === undefined) return true;
    if (by === NOBODY) return fills.length === 0;
    return fills.some(({ plugin }) => plugin === by);
  };

function Atlas({ by, at }: AtlasParams) {
  const reading = useAtlas();
  // Until the reader picks a map, it is the one that shows the place they were linked to.
  const [linked] = useState(at);
  const [picked, setMap] = useState<MapName | null>(null);
  const linkedTo = reading.points.find(({ name }) => name === linked);
  const map = picked ?? (linkedTo === undefined || linkedTo.place.on === "page" ? "page" : "call");
  const [scene, setScene] = useState({ path: HOME });
  const [using, setUsing] = useState(false);
  const [doc, setDoc] = useState<Document | null>(null);
  const [sought, setSought] = useState("");
  const { drawing, marked, numbers } = useNumbered(doc);
  const [hovered, setHovered] = useHovered();

  // What is open and whose additions are shown are the address, so either can be linked to.
  const go = useCallback(
    (next: AtlasParams) => replacePath(atlasPath({ by, at, ...next })),
    [by, at],
  );
  const shown = useMemo(() => shownFor(by), [by]);
  const groups = useMemo(
    () =>
      (by === undefined && sought === "" ? mapGroups : wholeLegend)(
        map,
        reading.points,
        marked,
      ).map(({ points, ...group }) => ({
        ...group,
        points: points.filter((point) =>
          sought === ""
            ? point.name === at || shown(point)
            : shown(point) && answers(point, sought, reading.nameOf),
        ),
      })),
    [map, reading, marked, shown, by, sought, at],
  );
  /** Show what `next` adds, and keep the place open where that one adds to it. */
  const showBy = (next: string | undefined) => {
    const opened = reading.points.find(({ name }) => name === at);
    go({ by: next, at: opened !== undefined && shownFor(next)(opened) ? at : undefined });
  };
  const plugin = by === undefined || by === NOBODY ? null : by;
  const active = hovered ?? (at === undefined ? null : { point: at });
  const looking: Looking = {
    reading,
    shown,
    by: plugin,
    active,
    pointed: hovered !== null,
    onHover: setHovered,
    onPick: (point) => go({ at: point }),
  };

  return (
    <div className="flex h-full min-h-0 bg-background max-lg:flex-col" data-atlas="true">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 px-6 pt-5 max-lg:px-3 max-lg:pt-3">
        <Header map={map} onMap={setMap} by={by} onBy={showBy} reading={reading} />
        <div className="relative flex min-h-0 flex-1 flex-col">
          {/* Out of sight behind the other map the copy stays as it is, so coming back loads nothing. */}
          <div
            inert={map !== "page"}
            className={cn(
              "flex min-h-0 flex-1 flex-col gap-3",
              map !== "page" && "invisible absolute inset-0",
            )}
          >
            <SceneBar scene={scene.path} onScene={setScene} using={using} onUsing={setUsing} />
            <Twin scene={scene} using={using} drawing={drawing} onDocument={setDoc} {...looking} />
          </div>
          {map === "call" ? <CallMap {...looking} /> : null}
        </div>
      </div>
      <aside
        aria-label="Places"
        className="flex w-80 shrink-0 flex-col overflow-y-auto border-l border-foreground/[0.06] max-lg:h-2/5 max-lg:w-full max-lg:border-l-0 max-lg:border-t"
      >
        <SearchField
          label="Find a place, or something added"
          value={sought}
          onChange={setSought}
          className="sticky top-0 z-10 bg-background"
        />
        {groups.every(({ points }) => points.length === 0) ? (
          <p className="px-3 py-4 text-meta text-muted-foreground">Nothing matches</p>
        ) : null}
        <PointList
          groups={groups}
          numbers={map === "page" ? numbers : null}
          reading={reading}
          by={plugin}
          active={active}
          open={at ?? null}
          onHover={setHovered}
          onOpen={(point) => go({ at: point ?? undefined })}
          onPlugin={showBy}
          onShow={({ on, how }) => {
            setMap("page");
            setScene({ path: on });
            setUsing(how !== undefined);
          }}
        />
      </aside>
    </div>
  );
}

/** The atlas's page; inside its own copy it says so rather than draw a copy of a copy. */
export default function AtlasPage({ params }: ViewProps<AtlasParams>) {
  return window.name === TWIN_WINDOW ? (
    <WorkspaceState title="This is the atlas's copy of kb" />
  ) : (
    <Atlas {...params} />
  );
}
