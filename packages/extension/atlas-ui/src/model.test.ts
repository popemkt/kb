import { describe, expect, it } from "vitest";
import type { PointDefinition } from "@kb/contracts";
import {
  agentBrief,
  atlasPoints,
  fillsByPlugin,
  mapLegend,
  pointsAlongCall,
  reachOf,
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
const only = (points: readonly AtlasPoint[], name: string): AtlasPoint => {
  const found = points.find((point) => point.name === name);
  if (found === undefined) throw new Error(`no ${name}`);
  return found;
};

describe("atlasPoints", () => {
  it("shows a point nobody has added to, which no kernel reports", () => {
    expect(only(atlasPoints([], CORE), "ui.shelf")).toMatchObject({
      fills: [],
      declaredBy: null,
      place: { on: "page" },
    });
  });

  it("shows a point an extension declares, said in its own words or by its name", () => {
    const about = { title: "Beside", noun: "panels", summary: "Add a panel." };
    const points = atlasPoints(
      [
        report("ext.recipes.beside", { owner: "recipes/page", spec: { ...spec, about } }),
        report("ext.recipes.quiet", { owner: "recipes" }),
      ],
      CORE,
    );
    expect(only(points, "ext.recipes.beside")).toMatchObject({ about, declaredBy: "recipes" });
    expect(only(points, "ext.recipes.quiet").about.title).toBe("ext.recipes.quiet");
  });

  it("counts a contribution loaded on two hosts once", () => {
    const points = atlasPoints(
      [
        report("act/guard", { listeners: [{ owner: "canvas/a", id: "ext.canvas.run" }] }),
        report("act/guard", { listeners: [{ owner: "canvas", id: "canvas.run" }] }),
      ],
      CORE,
    );
    const guard = only(points, "act/guard");
    expect(guard.fills).toEqual([{ plugin: "canvas", id: "ext.canvas.run" }]);
    expect([...fillsByPlugin(guard, (name) => name.toUpperCase()).keys()]).toEqual(["CANVAS"]);
  });

  it("puts a point that names a call's step on the call", () => {
    expect(
      pointsAlongCall(atlasPoints([], CORE)).map(({ point, step }) => [point.name, step]),
    ).toEqual([["act/guard", 3]]);
  });
});

describe("reachOf", () => {
  const served = { sdk: { ShelfPoint: { kind: "point", name: "ui.shelf" } } };
  it("reads the key from what the host serves, and says when there is none", () => {
    const points = atlasPoints([], CORE);
    expect(reachOf(only(points, "ui.shelf"), served)).toEqual({
      by: "key",
      key: "ShelfPoint",
      module: "sdk",
    });
    expect(reachOf(only(points, "act/guard"), served)).toBeNull();
    expect(agentBrief(only(points, "act/guard"), null, String)).toContain("cannot reach it yet");
  });
});

describe("mapLegend", () => {
  it("numbers what is drawn on this screen and lists the rest of the page beside it", () => {
    const points = atlasPoints([report("ext.recipes.beside")], CORE);
    const { groups, numbers } = mapLegend("page", points, ["ext.recipes.beside"]);
    expect(groups.map(({ points: listed }) => listed.map(({ name }) => name))).toEqual([
      ["ext.recipes.beside"],
      ["ui.shelf"],
    ]);
    expect([...numbers]).toEqual([["ext.recipes.beside", 1]]);
  });
});
