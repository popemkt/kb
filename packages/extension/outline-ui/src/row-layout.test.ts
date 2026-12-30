import { describe, expect, it } from "vitest";
import type { Contribution } from "@kb/plugin";
import type { OutlineNode } from "@kb/ui-sdk";
import { familyId, layoutFields as f, layoutOf, option } from "./row-layout";
import type { RowPart } from "./row-plan";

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
});
