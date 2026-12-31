import { describe, expect, it } from "vitest";
import { kindsOf, present, SYSTEM_IDS } from "@kb/model";
import type { Contribution } from "@kb/plugin";
import type { OutlineNode } from "@kb/ui-sdk";
import {
  familyId,
  layoutFields as f,
  layoutOf,
  differ,
  moveIn,
  moveTo,
  positions,
  shownIn,
  option,
  type RowLayout,
} from "./row-layout";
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

function rankAt(layout: RowLayout, id: string, before?: string) {
  const moving = present(
    layout.placements.find((p) => p.id === id),
    id,
  );
  const move = present(moveTo(layout, moving, "after", before ?? null), "move");
  expect([...move.ranks.keys()]).toEqual([id]);
  return present(move.ranks.get(id), "rank");
}

describe("row layout data", () => {
  it("the limited slot and its gaps put quiet parts last until explicitly ranked", () => {
    const end = { ...part, value: { ...part.value, places: ["end"] as const } };
    const quiet = { ...end, id: "quiet", value: { ...end.value, when: "point" as const } };
    const layout = plan([], [quiet, end, lock]);
    const slot = shownIn(layout, "end");
    expect(slot.map((p) => p.id)).toEqual([lock.id, end.id, quiet.id]);
    const moving = present(slot[1], "end");
    expect(positions(layout, moving, "end").map((gap) => gap.previous?.id)).toEqual([
      lock.id,
      quiet.id,
    ]);
    expect(moveTo(layout, moving, "end", quiet.id)).toBeUndefined();
  });

  it("a drop between equal ranks repairs the second neighbour and previews the saved order", () => {
    const entries = ["a", "b", "c"].map((id) => ({ ...part, id }));
    const tied = ["a", "b"].map((id) =>
      node("rule." + id, {
        [f.part]: [{ t: "str", v: id }],
        [f.place]: [option(f.place, "after")],
        [f.rank]: [{ t: "str", v: "a" }],
      }),
    );
    const layout = plan(tied, entries);
    const move = present(moveTo(layout, present(layout.placements[2], "c"), "after", "b"), "move");
    expect([...move.ranks.keys()]).toEqual(["c", "b"]);
    const family = node(familyId, { [f.rows]: references("rule.a", "rule.b") });
    const preview = layoutOf(
      entries,
      (id) => [family, ...tied].find((n) => n.id === id),
      [],
      familyId,
      [move],
    );
    expect(shownIn(preview, "after").map((p) => p.id)).toEqual(["a", "c", "b"]);
  });

  it("expanded fields cannot change the rank of a registered neighbour", () => {
    const [a, b, c] = ["a", "b", "c"].map((id) => ({ ...part, id }));
    if (!a || !b || !c) throw Error("Missing contribution");
    const member = { ...part, id: "fare", value: { ...part.value, group: lock.id } };
    const slot = plan([], [lock, member, a, b, c]);
    const rank = rankAt(slot, a.id, c.id);
    const moved = node("rule", {
      [f.part]: [{ t: "str", v: a.id }],
      [f.place]: [option(f.place, "after")],
      [f.rank]: [{ t: "str", v: rank }],
    });
    for (const entries of [
      [lock, member, a, b, c],
      [lock, a, b, c],
    ]) {
      expect(
        plan([moved], entries)
          .placements.filter((p) => p.id.length === 1)
          .map((p) => p.id),
      ).toEqual(["b", "a", "c"]);
    }
  });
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
    expect(plan([]).slots.get("end")?.two).toBe(true);
  });
  it("takes a field’s place from the tag, the field, then the group", () => {
    const group = { ...part, id: "outline.fields" };
    const field = {
      ...part,
      id: "outline.fields.fare",
      value: { ...part.value, group: group.id, fieldId: "fare" },
    };
    const items = [
      node(familyId, { [f.rows]: references("move") }),
      node("move", {
        [f.part]: [{ t: "str", v: group.id }],
        [f.place]: [option(f.place, "right")],
      }),
      node("fare", { [f.place]: [option(f.place, "after")] }),
      node("train", { [f.rows]: references("omit") }),
      node("omit", { [f.part]: [{ t: "str", v: field.id }], [f.place]: [option(f.place, "out")] }),
    ];
    const nodes = new Map(items.map((n) => [n.id, n]));
    const draw = () => layoutOf([group, field], (id) => nodes.get(id), ["train"]);
    expect(draw().placements[1]?.place).toBe("out");
    nodes.delete("omit");
    expect(draw().placements[1]?.place).toBe("after");
    expect(draw().separate.has("fare")).toBe(true);
    nodes.set("fare", node("fare", { [f.place]: [option(f.place, "words")] }));
    expect(draw().placements[1]?.place).toBe("right");
    expect(draw().separate.size).toBe(0);
    expect(shownIn(draw(), "right").map((p) => p.id)).toEqual([group.id]);
  });
  it("keeps fields together on their own line without losing the timing of a field", () => {
    const places = ["below", "under", "after"] as const;
    const group = { ...part, value: { ...part.value, places } };
    const field = {
      ...part,
      id: "fare",
      value: { ...part.value, places, group: group.id, fieldId: "fare" },
    };
    const quiet = node("quiet", {
      [f.part]: [{ t: "str", v: field.id }],
      [f.when]: [option(f.when, "point")],
    });
    for (const place of places) {
      const move = node("move", {
        [f.part]: [{ t: "str", v: group.id }],
        [f.place]: [option(f.place, place)],
      });
      expect(plan([quiet, move], [group, field]).separate.has("fare")).toBe(place === "after");
    }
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
    expect(layout.slots.get("end")).toEqual({ two: true });
    expect(forTags("second", "short").placements[0]).toMatchObject({ place: "out", when: "point" });
    expect(forTags("short").slots.get("end")).toEqual({ two: false });
    nodes.delete("move");
    expect(forTags("short").placements[0]).toMatchObject({ place: "after", when: "point" });
    nodes.set("all", node("all", { ...forPart, [f.place]: [option(f.place, "out")] }));
    expect(forTags("short").placements[0]).toMatchObject({ place: "out", when: "point" });
  });

  it("ranks just the moved contribution, with one independent position for a tag", () => {
    const next = { ...part, id: "notes.day" };
    const last = { ...part, id: "notes.week" };
    const entries = [part, next, last];
    const rule = (id: string, order: string) =>
      node(id, {
        [f.part]: [{ t: "str", v: last.id }],
        [f.place]: [option(f.place, "after")],
        [f.rank]: [{ t: "str", v: order }],
      });
    const rules = new Map<string, OutlineNode>();
    const read = (...tags: string[]) => layoutOf(entries, (id) => rules.get(id), tags);
    const ids = (...tags: string[]) => read(...tags).placements.map(({ id }) => id);
    expect(ids()).toEqual([part.id, next.id, last.id]);
    const earlier = rankAt(read(), last.id, next.id);
    rules.set("shared", rule("shared", earlier));
    rules.set(familyId, node(familyId, { [f.rows]: references("shared") }));
    expect(ids()).toEqual([part.id, last.id, next.id]);
    const first = rankAt(read(), last.id, part.id);
    rules.set("own", rule("own", first));
    rules.set("trip", node("trip", { [f.rows]: references("own") }));
    expect(ids("trip")).toEqual([last.id, part.id, next.id]);
    expect(ids("other")).toEqual([part.id, last.id, next.id]);
    rules.set("own", rule("own", rankAt(read("trip"), last.id)));
    expect(ids("trip")).toEqual([part.id, next.id, last.id]);
  });

  it("takes a field off every ticked tag, also where it still travels with Fields", () => {
    const places = ["below", "after", "end"] as const;
    const group = { ...part, id: "fields", value: { ...part.value, places } };
    const fare = {
      ...part,
      id: "fare",
      value: { ...part.value, places, group: group.id, fieldId: "fare" },
    };
    const nodes = new Map(
      [
        node("a", { [f.rows]: references("own", "all") }),
        node("own", {
          [f.part]: [{ t: "str", v: fare.id }],
          [f.place]: [option(f.place, "after")],
        }),
        node("all", {
          [f.place]: [option(f.place, "end")],
          [f.limit]: [{ t: "bool", v: false }],
        }),
      ].map((n) => [n.id, n]),
    );
    const read = (tag: string, changes?: Parameters<typeof layoutOf>[4]) =>
      layoutOf([group, fare], (id) => nodes.get(id), [tag], familyId, changes);
    const owners = [read("a"), read("b")];
    const drawn = (tag: string) =>
      present(
        read(tag).placements.find((p) => p.id === fare.id),
        "field",
      );
    const off = present(moveIn({ layout: read("a"), owners }, drawn("a"), "out"), "move");
    expect(off.map(({ target }) => target)).toEqual(["a", "b"]);
    const placeOn = (tag: string) => read(tag, off).placements.find((p) => p.id === fare.id)?.place;
    expect([placeOn("a"), placeOn("b")]).toEqual(["out", "out"]);
    // Put back in the list it came from, it goes on travelling with Fields,
    // whatever another ticked tag does with it.
    const listed = { ...drawn("b"), place: "out" as const };
    expect(
      moveIn({ layout: read("b"), owners: [read("b"), read("c")] }, listed, "out"),
    ).toBeUndefined();
    expect(moveIn({ layout: read("b"), owners }, listed, "out")).toBeUndefined();
    expect(moveIn({ layout: read("b"), owners: [read("b")] }, listed, "below")).toHaveLength(1);
    // The same goes for a place on the row.
    expect(moveIn({ layout: read("a"), owners }, drawn("a"), "after", null)).toBeUndefined();
    expect(differ(owners)).toBe(true);
    expect(differ([read("b"), read("c")])).toBe(false);
    // A limit alone is a difference too.
    nodes.set("a", node("a", { [f.rows]: references("all") }));
    expect(differ([read("a"), read("b")])).toBe(true);
  });
});
