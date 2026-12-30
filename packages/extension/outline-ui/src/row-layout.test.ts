import { describe, expect, it } from "vitest";
import { kindsOf, SYSTEM_IDS } from "@kb/model";
import type { Contribution } from "@kb/plugin";
import type { OutlineNode } from "@kb/ui-sdk";
import { familyId, layoutFields as f, layoutOf, option } from "./row-layout";
import type { RowPart } from "./row-plan";

const references = (...ids: string[]) => ids.map((v) => ({ t: "ref" as const, v }));

function node(id: string, props: OutlineNode["props"]): OutlineNode {
  return {
    id,
    props,
    text: "",
    createdAt: "",
    updatedAt: "",
    collapsed: true,
    tags: [],
    parentId: null,
    children: [],
  };
}
const lock: Contribution<RowPart> = {
  owner: "outline",
  aliases: [],
  id: "outline.lock",
  value: { label: "Padlock", places: ["end", "before"], required: true, draw: () => null },
};
const part: Contribution<RowPart> = {
  owner: "notes",
  aliases: [],
  id: "notes.date",
  value: { label: "Date", places: ["after", "right"], draw: () => null },
};
function plan(rules: OutlineNode[], active = [lock, part]) {
  const family = node(familyId, {
    [f.rows]: rules
      .map(({ id }) => ({ t: "ref" as const, v: id }))
      .concat([{ t: "ref", v: "deleted" }]),
  });
  const nodes = new Map([family, ...rules].map((n) => [n.id, n]));
  return layoutOf(active, (id) => nodes.get(id));
}

describe("row layout data", () => {
  it.each(["out", "words", "bullet", "right", "unknown"])(
    "a rule cannot put the lock in %s",
    (place) => {
      const rule = node("setting", {
        [f.part]: [{ t: "str", v: lock.id }],
        [f.place]: [option(f.place, place)],
      });
      expect(plan([rule]).placements[0]?.place).toBe("end");
    },
  );
  it("a partly written rule leaves other choices alone, even across a plugin restart", () => {
    const rule = node("move", {
      [f.part]: [{ t: "str", v: part.id }],
      [f.place]: [option(f.place, "right")],
    });
    const quiet = node("quiet", {
      [f.part]: [{ t: "str", v: lock.id }],
      [f.when]: [option(f.when, "always")],
    });
    const rules = [node("blank", {}), rule, quiet];
    expect(plan(rules, [lock]).placements).toHaveLength(1);
    expect(plan(rules).placements).toMatchObject([
      { place: "end", when: "always" },
      { place: "right", when: "always" },
    ]);
    expect(plan([]).limits.get("end")?.two).toBe(true);
  });
  it("resolves place, timing and limit independently, first tag then its ancestors", () => {
    const forPart = { [f.part]: [{ t: "str" as const, v: part.id }] };
    const child = node("short", {
      [SYSTEM_IDS.extendsField]: references("parent"),
      [f.rows]: references("quiet"),
    });
    const general = node(familyId, { [f.rows]: references("all", "familyLimit") });
    const settings = [
      child,
      general,
      node("all", { ...forPart, [f.place]: [option(f.place, "after")] }),
      node("familyLimit", {
        [f.place]: [option(f.place, "end")],
        [f.limit]: [{ t: "bool", v: false }],
      }),
      node("quiet", { ...forPart, [f.when]: [option(f.when, "point")] }),
      node("parent", { [f.rows]: references("move") }),
      node("move", { ...forPart, [f.place]: [option(f.place, "right")] }),
      node("second", { [f.rows]: references("hide", "two") }),
      node("hide", { ...forPart, [f.place]: [option(f.place, "out")] }),
      node("two", { [f.place]: [option(f.place, "end")], [f.limit]: [{ t: "bool", v: true }] }),
    ];
    const nodes = new Map(settings.map((n) => [n.id, n]));
    const lookup = (id: string) => nodes.get(id);
    const forTags = (...tags: string[]) =>
      layoutOf(
        [part],
        lookup,
        kindsOf(node("task", { [SYSTEM_IDS.typeField]: references(...tags) }), lookup),
      );
    const layout = forTags("short", "second");
    expect(layout.placements[0]).toMatchObject({
      place: "right",
      when: "point",
      rule: { id: "quiet", place: undefined },
    });
    expect(layout.limits.get("end")).toEqual({ two: true });
    expect(forTags("second", "short").placements[0]).toMatchObject({ place: "out", when: "point" });
    expect(forTags("short").limits.get("end")).toEqual({ two: false });
    nodes.delete("move");
    expect(forTags("short").placements[0]).toMatchObject({ place: "after", when: "point" });
    nodes.set("all", node("all", { ...forPart, [f.place]: [option(f.place, "out")] }));
    expect(forTags("short").placements[0]).toMatchObject({ place: "out", when: "point" });
  });
});
