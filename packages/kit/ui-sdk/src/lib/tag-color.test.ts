import { describe, expect, it } from "vitest";
import {
  TAG_PALETTE,
  djb2Hash,
  fieldInkOn,
  hashTagColor,
  nodeTagColors,
  UNTAGGED_COLOR,
  tagColorOf,
  tagPalette,
  type TagPalette,
  tagColorAlpha,
  tagColorFill,
} from "./tag-color.ts";
import type { WireNode } from "@kb/contracts";
import { GraphProjection, partOfGraph, wireToOutlineMap } from "./graph-projection";
import { schemaOf } from "./schema";
import type { TagBadge } from "./types";
import { SYSTEM_IDS } from "@kb/model";

function tagNode(
  id: string,
  props: WireNode["props"] = {},
  createdAt = "2026-01-01T00:00:00.000Z",
): WireNode {
  return {
    id,
    text: id,
    children: [],
    props: { [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }], ...props },
    createdAt,
    updatedAt: createdAt,
  };
}

function at(day: number): string {
  return `2026-01-0${day}T00:00:00.000Z`;
}

/** The palette of a workspace holding exactly `nodes`. */
function refs(...ids: string[]): WireNode["props"][string] {
  return ids.map((v) => ({ t: "ref" as const, v }));
}

function graph(...nodes: WireNode[]): TagPalette {
  return tagPalette(nodes);
}

function tag(id: string, color: string): TagBadge {
  return { id, name: id, state: "live", color };
}

describe("tag color hash (DESIGN-RESKIN §1.8)", () => {
  it("maps tag ids deterministically into the 12-color palette", () => {
    const a = hashTagColor("tag.todo");
    const b = hashTagColor("tag.todo");
    expect(a).toBe(b);
    expect(TAG_PALETTE).toContain(a);
    const colors = TAG_PALETTE.map((_, i) => hashTagColor(`tag-palette-${i}`));
    expect(new Set(colors).size).toBeGreaterThan(1);
  });

  it("djb2Hash is stable for known inputs", () => {
    expect(djb2Hash("tag.todo")).toBe(djb2Hash("tag.todo"));
    expect(typeof djb2Hash("x")).toBe("number");
  });

  it("matches nxus getSupertagColor (Math.abs hash % 12)", () => {
    expect(hashTagColor("tag.todo")).toBe("#8b5cf6");
  });

  it("explicit color prop overrides the hash", () => {
    const withColor = (color?: string) =>
      graph(
        tagNode(
          "tag.todo",
          color === undefined ? {} : { [SYSTEM_IDS.colorField]: [{ t: "str", v: color }] },
        ),
      );
    expect(tagColorOf("tag.todo", withColor("#112233"))).toBe("#112233");
    expect(tagColorOf("tag.todo", withColor("  #aabbcc  "))).toBe("#aabbcc");
    expect(tagColorOf("tag.todo", withColor())).toBe(hashTagColor("tag.todo"));
    expect(tagColorOf("tag.todo", withColor(""))).toBe(hashTagColor("tag.todo"));
    // A tag the workspace does not hold is gone, and paints nothing.
    expect(tagColorOf("tag.gone", withColor())).toBe("");
  });
});

describe("a node's tag colors (the list, not the first)", () => {
  it("keeps every distinct tag color in tag order", () => {
    expect(
      nodeTagColors({
        tags: [tag("a", "#ef4444"), tag("b", "#22c55e"), tag("c", "#3b82f6")],
      }),
    ).toEqual(["#ef4444", "#22c55e", "#3b82f6"]);
  });

  it("collapses repeats and tolerates a missing node", () => {
    expect(nodeTagColors({ tags: [tag("a", "#ef4444"), tag("b", "#ef4444")] })).toEqual([
      "#ef4444",
    ]);
    expect(nodeTagColors({ tags: [] })).toEqual([]);
    expect(nodeTagColors(null)).toEqual([]);
    expect(nodeTagColors(undefined)).toEqual([]);
  });

  it("draws a tag in its own colour, and follows it as it changes", () => {
    const blue = { [SYSTEM_IDS.colorField]: [{ t: "str" as const, v: "#3b82f6" }] };
    const kind = tagNode("tag.kind");
    const plain = { ...tagNode("n.note"), props: {} };
    // The tag wears a tag of its own too: that one does not paint it.
    const typed = [SYSTEM_IDS.tag, "tag.kind"].map((v) => ({ t: "ref" as const, v }));
    const trip = tagNode("tag.trip", { [SYSTEM_IDS.typeField]: typed });
    const wire = [kind, trip, plain];
    const projection = new GraphProjection();
    const before = projection.carry(wire);
    expect(nodeTagColors(before.get("tag.trip"))).toEqual([
      tagColorOf("tag.trip", tagPalette(wire)),
    ]);
    expect(nodeTagColors(before.get("n.note"))).toEqual([]);
    const repainted = { ...trip, props: { ...trip.props, ...blue } };
    const after = projection.carry([kind, repainted, plain]);
    expect(nodeTagColors(after.get("tag.trip"))).toEqual(["#3b82f6"]);
    const part = partOfGraph([repainted], schemaOf({ wireNodes: [kind, repainted, plain] }));
    expect(nodeTagColors(part.get("tag.trip"))).toEqual(["#3b82f6"]);
  });

  it("redraws a tag whose slot another tag took", () => {
    const projection = new GraphProjection();
    const trip = tagNode("tag.trip");
    const slot = nodeTagColors(projection.carry([trip]).get("tag.trip"))[0] ?? "";
    const taken = tagNode("tag.new", { [SYSTEM_IDS.colorField]: [{ t: "str", v: slot }] });
    const wire = [trip, taken];
    const [now] = nodeTagColors(projection.carry(wire).get("tag.trip"));
    expect(now).toBe(tagColorOf("tag.trip", tagPalette(wire)));
    expect(now).not.toBe(slot);
  });
});

describe("tag color as a paint value", () => {
  it("weakens any CSS color, not just a 6-digit hex", () => {
    // The bug this replaces: `"red" + "20"` is not a color.
    expect(tagColorAlpha("red", 12.5)).toBe("color-mix(in oklab, red 12.5%, transparent)");
    expect(tagColorAlpha("#ef4444", 25)).toBe("color-mix(in oklab, #ef4444 25%, transparent)");
  });

  it("paints one color solid and no colors at all", () => {
    expect(tagColorFill(["#ef4444"])).toBe("#ef4444");
    expect(tagColorFill([])).toBeNull();
    expect(tagColorFill([], 12.5)).toBeNull();
  });

  it("divides many colors into equal wedges from the center", () => {
    expect(tagColorFill(["#ef4444", "#22c55e"])).toBe(
      "conic-gradient(from 0deg, #ef4444 0% 50%, #22c55e 50% 100%)",
    );
    expect(tagColorFill(["#ef4444", "#22c55e", "#3b82f6"])).toBe(
      "conic-gradient(from 0deg, #ef4444 0% 33.333%," +
        " #22c55e 33.333% 66.667%, #3b82f6 66.667% 100%)",
    );
  });

  it("tints each wedge when the surface is a tint", () => {
    expect(tagColorFill(["#ef4444"], 12.5)).toBe("color-mix(in oklab, #ef4444 12.5%, transparent)");
    expect(tagColorFill(["#ef4444", "#22c55e"], 12.5)).toBe(
      "conic-gradient(from 0deg," +
        " color-mix(in oklab, #ef4444 12.5%, transparent) 0% 50%," +
        " color-mix(in oklab, #22c55e 12.5%, transparent) 50% 100%)",
    );
  });
});

describe("tag colours in one graph do not collide (P2-3)", () => {
  // The first two `t<i>` ids that hash onto the same palette slot.
  const [first, second] = ((): [string, string] => {
    const seen = new Map<string, string>();
    for (let i = 0; ; i++) {
      const id = `t${i}`;
      const other = seen.get(hashTagColor(id));
      if (other !== undefined) return [other, id];
      seen.set(hashTagColor(id), id);
    }
  })();

  it("gives the second tag on a taken slot the next free one, and keeps the older one's", () => {
    const byId = graph(tagNode(first, {}, at(1)), tagNode(second, {}, at(2)));
    expect(tagColorOf(first, byId)).toBe(hashTagColor(first));
    const slot = TAG_PALETTE.findIndex((entry) => entry === hashTagColor(second));
    expect(tagColorOf(second, byId)).toBe(TAG_PALETTE[(slot + 1) % TAG_PALETTE.length]);
  });

  it("lets an explicit palette colour hold its slot", () => {
    const explicit = { [SYSTEM_IDS.colorField]: [{ t: "str" as const, v: hashTagColor(first) }] };
    const byId = graph(tagNode("tag.explicit", explicit, at(2)), tagNode(first, {}, at(1)));
    expect(tagColorOf("tag.explicit", byId)).toBe(hashTagColor(first));
    expect(tagColorOf(first, byId)).not.toBe(hashTagColor(first));
  });

  it("uses every slot once before any slot twice", () => {
    const tags = Array.from({ length: TAG_PALETTE.length + 1 }, (_, i) =>
      tagNode(`tag.${i}`, {}, `2026-01-01T00:00:${String(i).padStart(2, "0")}.000Z`),
    );
    const byId = graph(...tags);
    const colors = tags.map((t) => tagColorOf(t.id, byId));
    expect(new Set(colors.slice(0, TAG_PALETTE.length)).size).toBe(TAG_PALETTE.length);
  });

  it("paints untagged grey, outside the palette", () => {
    expect(TAG_PALETTE).not.toContain(UNTAGGED_COLOR);
  });
});

describe("one palette for the whole workspace (review: scoped projections)", () => {
  it("a projection of a subset keeps every tag's colour, because it reads the full graph's palette", () => {
    const [older, newer] = (() => {
      const seen = new Map<string, string>();
      for (let i = 0; ; i++) {
        const id = `s${i}`;
        const other = seen.get(hashTagColor(id));
        if (other !== undefined) return [other, id];
        seen.set(hashTagColor(id), id);
      }
    })();
    const tagged: WireNode = {
      id: "n.member",
      text: "member",
      children: [],
      props: { [SYSTEM_IDS.typeField]: [{ t: "ref", v: newer }] },
      createdAt: at(3),
      updatedAt: at(3),
    };
    const full = [tagNode(older, {}, at(1)), tagNode(newer, {}, at(2)), tagged];
    const workspaceColor = tagColorOf(newer, tagPalette(full));
    expect(workspaceColor).not.toBe(hashTagColor(newer));

    // A scope that drops the older tag: a palette of the subset would give
    // `newer` its hash slot back, i.e. repaint it.
    const scoped = [tagNode(newer, {}, at(2)), tagged];
    expect(tagColorOf(newer, tagPalette(scoped))).toBe(hashTagColor(newer));
    // A part of the graph is projected against the schema, and takes its chips from it.
    const projected = partOfGraph(scoped, schemaOf({ wireNodes: full }));
    expect(projected.get("n.member")?.tags[0]?.color).toBe(workspaceColor);
  });
});

describe("a field wears the colour of the tag that brings it (DESIGN-UI.md → Field values)", () => {
  const node = (id: string, props: WireNode["props"]): WireNode => ({
    id,
    text: id,
    children: [],
    props,
    createdAt: at(1),
    updatedAt: at(1),
  });
  const wire = [
    tagNode("t.event", { [SYSTEM_IDS.fieldsField]: refs("f.at") }),
    tagNode("t.task", {
      [SYSTEM_IDS.colorField]: [{ t: "str", v: "#22c55e" }],
      [SYSTEM_IDS.fieldsField]: refs("f.status"),
    }),
    tagNode("t.meeting", {
      [SYSTEM_IDS.colorField]: [{ t: "str", v: "#8b5cf6" }],
      [SYSTEM_IDS.extendsField]: refs("t.event"),
      [SYSTEM_IDS.fieldsField]: refs("f.venue", "f.status"),
    }),
    node("n", {
      [SYSTEM_IDS.typeField]: refs("t.task", "t.meeting"),
      "f.loose": [{ t: "str", v: "x" }],
    }),
  ];
  const byId = wireToOutlineMap(wire);
  const inkOf = (fieldId: string) => fieldInkOn(byId.get("n"), fieldId, byId);

  it("inks a field in its tag's colour, as a chip's text is inked", () => {
    expect(inkOf("f.venue")).toContain("#8b5cf6");
    expect(inkOf("f.venue")).toContain("var(--tag-ink-mix)");
  });

  it("gives a field two tags bring to the first, and an ancestor's field to the chip that brought it", () => {
    expect(inkOf("f.status")).toContain("#22c55e");
    expect(inkOf("f.at")).toContain("#8b5cf6");
  });

  it("leaves a field no tag brings, and a node with no tag, neutral", () => {
    expect(inkOf("f.loose")).toBeNull();
    expect(fieldInkOn(byId.get("t.task"), SYSTEM_IDS.colorField, byId)).toBeNull();
  });
});
