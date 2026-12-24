import { ATLAS_PATH } from "@kb/atlas";
import { cn, EnumSelect, RoutePoint, useContributions, WorkspaceState } from "@kb/ui-sdk";
import { useMemo, useState } from "react";
import { CallMap } from "./call-map";
import { useMarks } from "./marks";
import { fillsByPlugin, mapLegend, type MapName } from "./model";
import { PointList } from "./point-list";
import { Twin, TWIN_WINDOW } from "./twin";
import { pluginName, useAtlas, type AtlasReading } from "./use-atlas";

const MAPS: readonly { readonly id: MapName; readonly label: string }[] = [
  { id: "page", label: "On the page" },
  { id: "call", label: "Behind the page" },
];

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

/** The pages the copy can be sent to: every route that says where it opens. */
function useScenes(): readonly { readonly path: string; readonly label: string }[] {
  const routes = useContributions(RoutePoint);
  return useMemo(
    () =>
      routes.flatMap(({ value: { entry, view } }) =>
        entry === undefined || entry === ATLAS_PATH ? [] : [{ path: entry, label: view.label }],
      ),
    [routes],
  );
}

function Summary({ reading }: { readonly reading: AtlasReading }) {
  const empty = reading.points.filter(({ fills }) => fills.length === 0).length;
  const added = reading.points.filter(
    ({ declaredBy }) => reading.plugins.get(declaredBy ?? "")?.added === true,
  ).length;
  return (
    <div>
      <h1 className="kb-display text-title font-semibold text-foreground/90">Atlas</h1>
      <p className="text-meta text-muted-foreground">
        Every place a plugin can add to this kb, as it is running now: {reading.points.length}{" "}
        places, {empty} still open
        {added > 0 ? `, ${added} declared by your own extensions` : ""}.
      </p>
      {reading.problem === null ? null : (
        <p role="alert" className="text-meta text-destructive">
          The server's half is missing: {reading.problem}
        </p>
      )}
    </div>
  );
}

/** Where the copy goes next, and whether the reader is using it themself. */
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
      <label className="ml-auto flex items-center gap-2 text-meta text-muted-foreground">
        <input
          type="checkbox"
          checked={using}
          onChange={(event) => onUsing(event.target.checked)}
        />
        Use the copy (it is your real kb)
      </label>
    </div>
  );
}

function Atlas() {
  const reading = useAtlas();
  const [map, setMap] = useState<MapName>("page");
  const [scene, setScene] = useState({ path: "/" });
  const [using, setUsing] = useState(false);
  const [doc, setDoc] = useState<Document | null>(null);
  const marks = useMarks(doc);
  const [hovered, setHovered] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [plugin, setPlugin] = useState(EVERYONE);

  const points = useMemo(
    () => new Map(reading.points.map((point) => [point.name, point])),
    [reading.points],
  );
  const nameOf = useMemo(() => pluginName(reading.plugins), [reading.plugins]);
  const adders = useMemo(
    () =>
      [...new Set(reading.points.flatMap((point) => [...fillsByPlugin(point, nameOf).keys()]))]
        .toSorted((a, b) => a.localeCompare(b))
        .map((name) => ({ value: name, label: name })),
    [reading.points, nameOf],
  );
  const shown = (name: string) => {
    const point = points.get(name);
    return plugin === EVERYONE || (point !== undefined && fillsByPlugin(point, nameOf).has(plugin));
  };
  const { groups, numbers } = useMemo(
    () =>
      mapLegend(
        map,
        reading.points,
        marks.map(({ point }) => point),
      ),
    [map, marks, reading.points],
  );

  const active = hovered ?? open;
  const looking = { shown, active, onHover: setHovered, onPick: setOpen };

  return (
    <div className="flex h-full min-h-0 bg-background max-lg:flex-col" data-atlas="true">
      <div className="flex min-w-0 flex-1 flex-col gap-4 px-6 pt-5">
        <header className="flex flex-col gap-3">
          <Summary reading={reading} />
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <div className="flex gap-1">
              {MAPS.map(({ id, label }) => (
                <Tab key={id} pressed={map === id} onClick={() => setMap(id)}>
                  {label}
                </Tab>
              ))}
            </div>
            <label className="flex items-center gap-2 text-meta text-muted-foreground">
              Show what
              <EnumSelect
                value={plugin}
                options={[{ value: EVERYONE, label: "everyone" }, ...adders]}
                onChange={setPlugin}
                className="rounded-md border border-border bg-background px-1.5 py-0.5 text-meta text-foreground"
              />
              adds
            </label>
          </div>
        </header>
        {map === "page" ? (
          <>
            <SceneBar scene={scene.path} onScene={setScene} using={using} onUsing={setUsing} />
            <Twin
              scene={scene}
              using={using}
              marks={marks}
              points={points}
              onDocument={setDoc}
              {...looking}
            />
          </>
        ) : (
          <CallMap reading={reading} {...looking} />
        )}
      </div>
      <aside
        aria-label="Places"
        className="w-80 shrink-0 overflow-y-auto border-l border-foreground/[0.06] max-lg:h-2/5 max-lg:w-full max-lg:border-l-0 max-lg:border-t"
      >
        <PointList
          groups={groups}
          numbers={numbers}
          plugins={reading.plugins}
          shown={shown}
          active={active}
          open={open}
          onHover={setHovered}
          onOpen={setOpen}
        />
      </aside>
    </div>
  );
}

/** The atlas's page; inside its own copy it says so rather than draw a copy of a copy. */
export default function AtlasPage() {
  return window.name === TWIN_WINDOW ? (
    <WorkspaceState
      title="This is the atlas's copy of kb"
      description="Open another page here to see what can be added to it."
    />
  ) : (
    <Atlas />
  );
}
