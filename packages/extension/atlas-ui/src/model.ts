/**
 * The atlas's reading of the points: every point a kernel holds, joined
 * across the kernels it lives in, with core's own points that nobody has
 * added to yet, since an empty place is the one most worth seeing. Pure:
 * nothing here lists a point by name.
 */
import {
  CALL_STAGES,
  CORE_POINT_DEFINITIONS,
  type ExtensionReport,
  type PointDefinition,
} from "@kb/contracts";
import { kernelHosts, rootPluginName, type PointAbout, type PointSpec } from "@kb/plugin";

type ReportedPoint = ExtensionReport["points"][number];

/** One contribution at a point, and the plugin it is from. */
interface Fill {
  readonly plugin: string;
  readonly id: string;
}

/** Where on the atlas a point is shown. */
type AtlasPlace =
  | { readonly on: "page" }
  | { readonly on: "call"; readonly stage: string }
  | { readonly on: "around" };

export interface AtlasPoint {
  readonly name: string;
  readonly about: PointAbout;
  readonly spec: Omit<PointSpec, "contract" | "about">;
  /** The plugin that declares it; null for one of kb's own. */
  readonly declaredBy: string | null;
  readonly fills: readonly Fill[];
  readonly place: AtlasPlace;
}

/** What a point that says nothing of itself is shown as: its name, and that it is unexplained. */
function unexplained(name: string): PointAbout {
  return {
    title: name,
    noun: "contributions",
    summary: "The plugin that declares it does not say what it is for.",
  };
}

/**
 * What tells one contribution from another, whichever host holds it: a
 * family's server half contributes in `ext.<name>` and its page half in
 * `<name>` (`extensionNamespace`), so one guard loaded on both is one.
 */
function fillKey({ plugin, id }: Fill): string {
  return `${plugin} ${id.replace(/^ext\./u, "")}`;
}

function placeOf(spec: ReportedPoint["spec"] | PointSpec): AtlasPlace {
  const at = spec.about?.at;
  if (CALL_STAGES.some(({ id }) => id === at)) return { on: "call", stage: at ?? "" };
  const hosts = kernelHosts(spec);
  return hosts.length === 1 && hosts[0] === "page" ? { on: "page" } : { on: "around" };
}

function pointOf(
  name: string,
  spec: ReportedPoint["spec"] | PointSpec,
  declaredBy: string | null,
): AtlasPoint {
  const { about, cardinality, combine, kernel, tier } = spec;
  return {
    name,
    about: about ?? unexplained(name),
    spec: { cardinality, combine, kernel, tier },
    declaredBy,
    fills: [],
    place: placeOf(spec),
  };
}

/** Every point, kb's own first in the order they are defined, then each declared one. */
export function atlasPoints(
  reported: readonly ReportedPoint[],
  core: readonly PointDefinition[] = Object.values(CORE_POINT_DEFINITIONS),
): readonly AtlasPoint[] {
  const points = new Map(
    core
      .filter((definition) => definition.declared !== true)
      .map(({ name, spec }) => [name, pointOf(name, spec, null)]),
  );
  for (const { point, spec, owner, listeners } of reported) {
    const known =
      points.get(point) ?? pointOf(point, spec, owner === null ? null : rootPluginName(owner));
    const fills = new Map(known.fills.map((fill) => [fillKey(fill), fill]));
    for (const { owner: from, id } of listeners) {
      const fill = { plugin: rootPluginName(from), id };
      if (!fills.has(fillKey(fill))) fills.set(fillKey(fill), fill);
    }
    points.set(point, { ...known, fills: [...fills.values()] });
  }
  return [...points.values()];
}

/** A point's contributions, by what `nameOf` calls the plugin that made them, in the order made. */
export function fillsByPlugin(
  point: AtlasPoint,
  nameOf: (plugin: string) => string,
): ReadonlyMap<string, readonly string[]> {
  const grouped = new Map<string, string[]>();
  for (const { plugin, id } of point.fills)
    grouped.set(nameOf(plugin), [...(grouped.get(nameOf(plugin)) ?? []), id]);
  return grouped;
}

/** The points a call meets, each with the number of its step, in the order it meets them. */
export function pointsAlongCall(
  points: readonly AtlasPoint[],
): readonly { readonly point: AtlasPoint; readonly step: number }[] {
  return CALL_STAGES.flatMap(({ id }, index) =>
    points
      .filter(({ place }) => place.on === "call" && place.stage === id)
      .map((point) => ({ point, step: index + 1 })),
  );
}

/** How an extension reaches a point: the key it imports, a name it lists in `uses`, or no way yet. */
export type Reach =
  | { readonly by: "key"; readonly key: string; readonly module: string }
  | { readonly by: "name" }
  | null;

/** The point's key among what the host serves extensions, by the point it names. */
function servedKey(module: unknown, name: string): string | undefined {
  if (typeof module !== "object" || module === null) return undefined;
  return Object.entries(module).find(
    ([, value]: [string, unknown]) =>
      typeof value === "object" &&
      value !== null &&
      "kind" in value &&
      value.kind === "point" &&
      "name" in value &&
      value.name === name,
  )?.[0];
}

export function reachOf(
  point: Pick<AtlasPoint, "name" | "declaredBy">,
  served: Readonly<Record<string, unknown>>,
): Reach {
  if (point.declaredBy !== null) return { by: "name" };
  for (const [module, value] of Object.entries(served)) {
    const key = servedKey(value, point.name);
    if (key !== undefined) return { by: "key", key, module };
  }
  return null;
}

/** The lines an extension writes to add to the point. */
export function reachCode(point: AtlasPoint, reach: Reach): string | null {
  if (reach === null) return null;
  return reach.by === "key"
    ? `import { ${reach.key} } from "${reach.module}";\n\nctx.contribute(${reach.key}, { id, value })`
    : `uses: ["${point.name}"]\n\nconst point = yield* ctx.point("${point.name}");\nyield* ctx.contribute(point, { id, value });`;
}

/** The point as a message to an agent: everything the card says, as text. */
export function agentBrief(
  point: AtlasPoint,
  reach: Reach,
  nameOf: (plugin: string) => string,
): string {
  const code = reachCode(point, reach);
  return [
    `kb extension point \`${point.name}\`: ${point.about.title}.`,
    point.about.summary,
    `How contributions combine: ${point.spec.combine} (${point.spec.cardinality}).`,
    `Runs in: ${kernelHosts(point.spec).join(", ")}.`,
    `Declared by: ${point.declaredBy === null ? "kb" : nameOf(point.declaredBy)}.`,
    point.fills.length === 0
      ? "Nothing is contributed to it yet."
      : `Contributed now by: ${[...fillsByPlugin(point, nameOf).keys()].join(", ")}.`,
    code === null
      ? "A repository extension cannot reach it yet: the extension SDK does not offer its key."
      : `From an extension:\n\`\`\`ts\n${code}\n\`\`\``,
  ].join("\n");
}

/** The atlas's two maps: what is drawn on the page, and what a call goes through. */
export type MapName = "page" | "call";

export interface PointGroup {
  readonly title: string;
  readonly points: readonly AtlasPoint[];
}

/** What a map lists beside it: each group of points, and the number a drawn one carries. */
export function mapLegend(
  map: MapName,
  points: readonly AtlasPoint[],
  marked: readonly string[],
): { readonly groups: readonly PointGroup[]; readonly numbers: ReadonlyMap<string, number> } {
  if (map === "call") {
    const along = pointsAlongCall(points);
    return {
      groups: [
        { title: "The way of a call", points: along.map(({ point }) => point) },
        { title: "Around a call", points: points.filter(({ place }) => place.on === "around") },
      ],
      numbers: new Map(along.map(({ point, step }) => [point.name, step])),
    };
  }
  const numbers = new Map(marked.map((name, index) => [name, index + 1]));
  return {
    groups: [
      {
        title: "On this screen",
        points: marked.flatMap((name) => points.find((point) => point.name === name) ?? []),
      },
      {
        title: "Elsewhere on the page",
        points: points.filter(({ name, place }) => place.on === "page" && !numbers.has(name)),
      },
    ],
    numbers,
  };
}
