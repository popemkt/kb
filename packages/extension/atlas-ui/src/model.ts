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

/** What kb's own shell adds under: every plugin that is no extension's. */
export const SHELL = "core";

/** One contribution at a point, and the plugin it is from. */
export interface Fill {
  readonly plugin: string;
  readonly id: string;
  /** Its label or the node that names it, where the point says which (`PointSpec.nameBy`). */
  readonly name: string | null;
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

/** A contribution's id with its server half's namespace left off (`extensionNamespace`). */
const pageId = (id: string) => id.replace(/^ext\./u, "");

/**
 * What tells one contribution from another, whichever host holds it: a
 * family's server half contributes in `ext.<name>` and its page half in
 * `<name>`, so one guard loaded on both is one.
 */
function fillKey({ plugin, id }: Pick<Fill, "plugin" | "id">): string {
  return `${plugin} ${pageId(id)}`;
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

/**
 * Every point, kb's own first in the order they are defined, then each
 * declared one. A plugin `isExtension` does not know is part of the shell.
 */
export function atlasPoints(
  reported: readonly ReportedPoint[],
  isExtension: (plugin: string) => boolean,
  core: readonly PointDefinition[] = Object.values(CORE_POINT_DEFINITIONS),
): readonly AtlasPoint[] {
  const pluginOf = (owner: string) => {
    const root = rootPluginName(owner);
    return isExtension(root) ? root : SHELL;
  };
  const points = new Map(
    core
      .filter((definition) => definition.declared !== true)
      .map(({ name, spec }) => [name, pointOf(name, spec, null)]),
  );
  for (const { point, spec, owner, listeners } of reported) {
    const known =
      points.get(point) ?? pointOf(point, spec, owner === null ? null : pluginOf(owner));
    const fills = new Map(known.fills.map((fill) => [fillKey(fill), fill]));
    for (const { owner: from, id, name } of listeners) {
      const fill = { plugin: pluginOf(from), id, name: name ?? null };
      if (!fills.has(fillKey(fill))) fills.set(fillKey(fill), fill);
    }
    points.set(point, { ...known, fills: [...fills.values()] });
  }
  return [...points.values()];
}

/**
 * A point's contributions, by the plugin that made them: those of `first`,
 * the plugin the reader asked about, then the others in the order made.
 */
export function fillsByPlugin(
  point: AtlasPoint,
  first: string | null = null,
): ReadonlyMap<string, readonly Fill[]> {
  const grouped = new Map<string, Fill[]>();
  if (point.fills.some(({ plugin }) => plugin === first)) grouped.set(first ?? SHELL, []);
  for (const fill of point.fills)
    grouped.set(fill.plugin, [...(grouped.get(fill.plugin) ?? []), fill]);
  return grouped;
}

/** The contribution a mark names by its id at `point`, or undefined for one that has gone. */
export function fillAt(point: AtlasPoint | undefined, id: string): Fill | undefined {
  return point?.fills.find((fill) => pageId(fill.id) === pageId(id));
}

/** `id` as words: "outline.query-builder" is "Outline query builder". */
function spoken(id: string): string {
  const said = id.replaceAll(/[-_./]+/gu, " ").trim();
  return said.charAt(0).toUpperCase() + said.slice(1);
}

/**
 * What a person calls a contribution: its label, or the text of the node
 * that names it (`textOf`), or else its id said as words, its plugin's
 * namespace left off.
 */
export function fillName(
  { plugin, id, name }: Fill,
  textOf: (id: string) => string | undefined,
): string {
  const said = name ?? id;
  const text = name === null ? undefined : textOf(name);
  if (text !== undefined) return text;
  if (name !== null && !/^[a-z][a-z0-9]*(?:[-./][a-z0-9]+)+$/u.test(name)) return name;
  const local = pageId(said);
  return spoken(local.startsWith(`${plugin}.`) ? local.slice(plugin.length + 1) : local);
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

/** What the brief for an agent is made of, beside the point. */
interface Brief {
  /** What the person wants there, in their words; empty for the place alone. */
  readonly wish: string;
  readonly reach: Reach;
  /** What a contribution is, as the SDK types it; null where it types none. */
  readonly takes: string | null;
  readonly labelOf: (plugin: string) => string;
}

const fenced = (code: string) => `\`\`\`ts\n${code}\n\`\`\``;

/** The point as a message to an agent: everything the card says, as text. */
export function agentBrief(point: AtlasPoint, { wish, reach, takes, labelOf }: Brief): string {
  const code = reachCode(point, reach);
  return [
    ...(wish === "" ? [] : [`Write a kb extension that adds this: ${wish}`, ""]),
    `${wish === "" ? "kb extension point" : "Add it at the extension point"} \`${point.name}\`: ${point.about.title}.`,
    point.about.summary,
    `How contributions combine: ${point.spec.combine} (${point.spec.cardinality}).`,
    `Runs in: ${kernelHosts(point.spec).join(", ")}.`,
    `Declared by: ${point.declaredBy === null ? "kb" : labelOf(point.declaredBy)}.`,
    point.fills.length === 0
      ? "Nothing is contributed to it yet."
      : `Contributed now by: ${[...fillsByPlugin(point).keys()].map(labelOf).join(", ")}.`,
    code === null
      ? "A repository extension cannot reach it yet: the extension SDK does not offer its key."
      : `From an extension:\n${fenced(code)}`,
    ...(takes === null ? [] : [`What it takes:\n${fenced(takes)}`]),
  ].join("\n");
}

/** The atlas's two maps: what is drawn on the page, and what a call goes through. */
export type MapName = "page" | "call";

export interface PointGroup {
  readonly title: string;
  /** Whether the title is shown: a call's step is read by it, and a page's numbers say as much as one would. */
  readonly headed?: boolean;
  readonly points: readonly AtlasPoint[];
}

/** The points of a call's step, `stage`. */
export function pointsAtStage(points: readonly AtlasPoint[], stage: string): readonly AtlasPoint[] {
  return points.filter(({ place }) => place.on === "call" && place.stage === stage);
}

/**
 * What a map lists beside it, then what only the other map shows, for a
 * reader looking for something wherever it is; `marked` is the points drawn on
 * screen now, in their numbers' order.
 */
export function wholeLegend(
  map: MapName,
  points: readonly AtlasPoint[],
  marked: readonly string[],
): readonly PointGroup[] {
  return [
    ...mapGroups(map, points, marked),
    map === "page"
      ? { title: "Behind the page", points: points.filter(({ place }) => place.on !== "page") }
      : { title: "On the page", points: points.filter(({ place }) => place.on === "page") },
  ];
}

/** What a map lists beside it; `marked` is the points drawn on screen now, in their numbers' order. */
export function mapGroups(
  map: MapName,
  points: readonly AtlasPoint[],
  marked: readonly string[],
): readonly PointGroup[] {
  if (map === "call")
    return [
      ...CALL_STAGES.map(({ id, title }, index) => ({
        title: `${index + 1}. ${title}`,
        headed: true,
        points: pointsAtStage(points, id),
      })),
      {
        title: "Around a call",
        headed: true,
        points: points.filter(({ place }) => place.on === "around"),
      },
    ];
  return [
    {
      title: "On this screen",
      points: marked.flatMap((name) => points.find((point) => point.name === name) ?? []),
    },
    {
      title: "Elsewhere",
      points: points.filter(({ name, place }) => place.on === "page" && !marked.includes(name)),
    },
  ];
}

/** Whether `point` answers a search for `words`: by its name, its words or what is added to it. */
export function answers(point: AtlasPoint, words: string, named: (fill: Fill) => string): boolean {
  const { title, noun, summary } = point.about;
  const said = [point.name, title, noun, summary, ...point.fills.map(named)]
    .join(" ")
    .toLowerCase();
  return words
    .toLowerCase()
    .split(/\s+/u)
    .every((word) => said.includes(word));
}
