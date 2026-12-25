import { describe, expect, it } from "vitest";
import type { PointDefinition } from "@kb/contracts";
import {
  agentBrief,
  answers,
  atlasPoints,
  fillAt,
  fillName,
  fillsByPlugin,
  mapGroups,
  pointsAtStage,
  reachOf,
  SHELL,
  wholeLegend,
  type AtlasPoint,
} from "./model";

const spec = { cardinality: "list", combine: "all", kernel: "page", tier: "T3" } as const;
const CORE: readonly PointDefinition[] = [
  { name: "ui.shelf", spec: { ...spec, about: { title: "Shelf", noun: "books", summary: "S." } } },
  {
    name: "act/guard",
    spec: {
      ...spec,
      kernel: ["registry", "page"],
      about: { title: "Guards", noun: "guards", summary: "G.", at: "decide" },
    },
  },
];
const report = (point: string, more: object = {}) => ({
  point,
  owner: null,
  spec,
  source: "page" as const,
  listeners: [],
  ...more,
});
/** The points of `reported`, where recipes, canvas and days are extensions. */
const read = (...reported: Parameters<typeof atlasPoints>[0]) =>
  atlasPoints(reported, (name) => ["recipes", "canvas", "days"].includes(name), CORE);
const only = (points: readonly AtlasPoint[], name: string): AtlasPoint => {
  const found = points.find((point) => point.name === name);
  if (found === undefined) throw new Error(`no ${name}`);
  return found;
};
const listed = (groups: ReturnType<typeof mapGroups>) =>
  groups.map(({ title, points }) => [title, points.map(({ name }) => name)]);

describe("atlasPoints", () => {
  it("shows a point nobody has added to, which no kernel reports", () => {
    expect(only(read(), "ui.shelf")).toMatchObject({
      fills: [],
      declaredBy: null,
      place: { on: "page" },
    });
  });

  it("shows a point an extension declares, said in its own words or by its name", () => {
    const about = { title: "Beside", noun: "panels", summary: "Add a panel." };
    const points = read(
      report("ext.recipes.beside", { owner: "recipes/page", spec: { ...spec, about } }),
      report("ext.recipes.quiet", { owner: "recipes" }),
    );
    expect(only(points, "ext.recipes.beside")).toMatchObject({ about, declaredBy: "recipes" });
    expect(only(points, "ext.recipes.quiet").about.title).toBe("ext.recipes.quiet");
  });

  it("counts a contribution loaded on two hosts once, and finds it by either's id", () => {
    const guard = only(
      read(
        report("act/guard", { listeners: [{ owner: "canvas/a", id: "ext.canvas.run" }] }),
        report("act/guard", { listeners: [{ owner: "canvas", id: "canvas.run" }] }),
      ),
      "act/guard",
    );
    expect(guard.fills).toEqual([{ plugin: "canvas", id: "ext.canvas.run", name: null }]);
    expect(fillAt(guard, "canvas.run")).toBe(guard.fills[0]);
    expect(fillAt(guard, "canvas.gone")).toBeUndefined();
  });

  it("reads what no extension adds as the shell's own", () => {
    const listeners = [
      { owner: "ui.core/routes", id: "home" },
      { owner: "ui.docks", id: "search" },
    ];
    expect(
      only(read(report("ui.shelf", { listeners })), "ui.shelf").fills.map(({ plugin }) => plugin),
    ).toEqual([SHELL, SHELL]);
  });
});

describe("fillsByPlugin", () => {
  const listeners = [
    { owner: "canvas", id: "a" },
    { owner: "days", id: "b" },
    { owner: "canvas", id: "c" },
  ];
  const shelf = only(read(report("ui.shelf", { listeners })), "ui.shelf");

  it("keeps the order things were added in, the plugin asked about first", () => {
    expect([...fillsByPlugin(shelf).keys()]).toEqual(["canvas", "days"]);
    expect([...fillsByPlugin(shelf, "days").keys()]).toEqual(["days", "canvas"]);
  });

  it("names no plugin that adds nothing there", () => {
    expect([...fillsByPlugin(shelf, "recipes").keys()]).toEqual(["canvas", "days"]);
  });
});

describe("fillName", () => {
  const texts = new Map([["sys.shortcut.find", "Find in page"]]);
  const named = (id: string, name: string | null, plugin = "outline") =>
    fillName({ plugin, id, name }, (node) => texts.get(node));

  it("is its label, or the text of the node that names it", () => {
    expect(named("outline.table", "Table")).toBe("Table");
    expect(named("outline.find", "sys.shortcut.find")).toBe("Find in page");
  });

  it("is its id said as words where nothing names it, its plugin left off", () => {
    expect(named("outline.query-builder", null)).toBe("Query builder");
    expect(named("ext.outline.query-builder", null)).toBe("Query builder");
    expect(named("days.today", null)).toBe("Days today");
  });

  it("is no node's id, when the node that names it has gone", () => {
    expect(named("outline.x", "outline.move-up")).toBe("Move up");
  });
});

describe("reachOf", () => {
  const served = { sdk: { ShelfPoint: { kind: "point", name: "ui.shelf" } } };
  const brief = { wish: "", takes: null, labelOf: String };

  it("reads the key from what the host serves, and says when there is none", () => {
    const points = read();
    expect(reachOf(only(points, "ui.shelf"), served)).toEqual({
      by: "key",
      key: "ShelfPoint",
      module: "sdk",
    });
    const guard = only(points, "act/guard");
    expect(reachOf(guard, served)).toBeNull();
    expect(agentBrief(guard, { ...brief, reach: null })).toContain("cannot reach it yet");
  });

  it("briefs an agent with the wish first, the lines to write and what they take", () => {
    const shelf = only(read(), "ui.shelf");
    const said = agentBrief(shelf, {
      ...brief,
      wish: "a shelf of cookbooks",
      reach: reachOf(shelf, served),
      takes: "interface Shelf {}",
    });
    expect(said.split("\n")[0]).toBe("Write a kb extension that adds this: a shelf of cookbooks");
    expect(said).toContain('import { ShelfPoint } from "sdk";');
    expect(said).toContain("What it takes:\n```ts\ninterface Shelf {}\n```");
  });
});

describe("the maps", () => {
  const points = read(report("ext.recipes.beside"));

  it("lists what is drawn on this screen, in its order, then the rest of the page", () => {
    expect(listed(mapGroups("page", points, ["ext.recipes.beside"]))).toEqual([
      ["On this screen", ["ext.recipes.beside"]],
      ["Elsewhere", ["ui.shelf"]],
    ]);
  });

  it("puts a point that names a call's step at that step", () => {
    expect(pointsAtStage(points, "decide").map(({ name }) => name)).toEqual(["act/guard"]);
    expect(listed(mapGroups("call", points, []))).toContainEqual([
      "3. It is allowed, or not",
      ["act/guard"],
    ]);
  });

  it("adds what only the other map shows for a reader looking anywhere", () => {
    expect(listed(wholeLegend("page", points, [])).at(-1)).toEqual([
      "Behind the page",
      ["act/guard"],
    ]);
    expect(listed(wholeLegend("call", points, [])).at(-1)).toEqual([
      "On the page",
      ["ui.shelf", "ext.recipes.beside"],
    ]);
  });
});

describe("answers", () => {
  const shelf = only(
    read(report("ui.shelf", { listeners: [{ owner: "canvas", id: "c", name: "Boards" }] })),
    "ui.shelf",
  );
  const finds = (words: string) => answers(shelf, words, ({ name }) => name ?? "");

  it("finds a place by its words and by what is added to it, whatever their order", () => {
    expect(finds("SHELF")).toBe(true);
    expect(finds("boards shelf")).toBe(true);
    expect(finds("shelf kitchen")).toBe(false);
  });
});
