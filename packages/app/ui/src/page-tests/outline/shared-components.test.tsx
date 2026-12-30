/**
 * W8b shared row/chip/field components — invariant #1 enforcement tests.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CircleHalfIcon } from "@phosphor-icons/react";
import {
  FieldRow,
  hashTagColor,
  OptionChip,
  TagChip,
  tagChipColors,
  TagChipGroup,
} from "@kb/ui-sdk";
import { browserSource } from "@/test-support/browser-packages";
import { fieldGlyphOf } from "@kb/outline-ui";

const outlineDir = browserSource("@kb/outline-ui");

function readOutlineSource(name: string): string {
  return readFileSync(path.join(outlineDir, name), "utf8");
}

const kitDir = browserSource("@kb/ui-sdk");

function readPrimitiveSource(name: string): string {
  return readFileSync(path.join(kitDir, "components", name), "utf8");
}

/** Whether `source` imports `name` from the kit. */
function importsFromKit(source: string, name: string): boolean {
  return new RegExp(`\\b${name}\\b[^;]*from "@kb/ui-sdk"`).test(source);
}

describe("shared outline components (W8b)", () => {
  it("TagChip paints through tagChipColors: a tint ground and a mixed ink", () => {
    const color = hashTagColor("tag.todo");
    const html = renderToStaticMarkup(
      createElement(TagChip, {
        tag: { id: "tag.todo", name: "todo", state: "live", color },
      }),
    );
    const paint = tagChipColors(color);
    expect(html).toContain(`background-color:${paint.backgroundColor}`);
    expect(html).toContain(`color:${paint.color}`);
    expect(html).toContain("kb-tag");
    // Height comes from --tag-h on .kb-tag, so the chip must not restate one.
    expect(html).not.toMatch(/h-\[\d+px\]/);
    expect(html).toContain("data-tag-chip");
  });

  it("a chip keeps its ink whole at rest, its mark's too, and the pointer fades the pill", () => {
    const chips = [
      createElement(TagChip, {
        tag: { id: "tag.todo", name: "todo", state: "live", color: "#112233" },
        onClick: () => undefined,
      }),
      createElement(OptionChip, { id: "o.doing", label: "Doing", state: "live", color: "#112233" }),
    ].map((chip) => renderToStaticMarkup(chip));
    for (const html of chips) {
      const classes = /<span[^>]*class="([^"]*\bkb-tag\b[^"]*)"/.exec(html)?.[1] ?? "";
      expect(classes).toContain("hover:opacity-70");
      expect(html).not.toMatch(/[\s"]opacity-/);
    }
  });

  it("TagChip exposes navigation and remove as sibling keyboard-reachable buttons", () => {
    const html = renderToStaticMarkup(
      createElement(TagChip, {
        tag: { id: "tag.todo", name: "todo", state: "live", color: "#112233" },
        onClick: () => undefined,
        onRemove: () => undefined,
      }),
    );
    expect(html).toContain('aria-label="Go to tag todo"');
    expect(html).toContain('aria-label="Remove tag todo"');
    expect(html.match(/<button/g) ?? []).toHaveLength(2);
    // Go and Remove are sibling buttons, never nested.
    expect(html).not.toMatch(/<button\b[^>]*>(?:(?!<\/button>).)*<button\b/s);
  });

  it("TagChip remove uses hash-overlay (opacity), never display toggle", () => {
    const html = renderToStaticMarkup(
      createElement(TagChip, {
        tag: { id: "tag.todo", name: "todo", state: "live", color: "#112233" },
        onRemove: () => undefined,
      }),
    );
    expect(html).toContain("data-tag-remove");
    expect(html).toContain("absolute");
    expect(html).toContain("kb-hidden");
    expect(html).toContain("group-hover/tag:kb-shown");
    expect(html).not.toContain("group-hover/tag:flex");
    // Remove is not a flex sibling that appears on hover — mark slot is fixed.
    expect(html).toContain("data-tag-mark");
  });

  it("TagChip has no configure affordance", () => {
    const html = renderToStaticMarkup(
      createElement(TagChip, {
        tag: { id: "tag.todo", name: "todo", state: "live", color: "#112233" },
        onClick: () => undefined,
      }),
    );
    expect(html).not.toContain("Configure tag");
    expect(html).not.toContain("GearSix");
    expect(readPrimitiveSource("tag-chip.tsx")).not.toContain("GearSix");
    expect(readPrimitiveSource("tag-chip.tsx")).not.toContain("onConfigure");
    expect(readPrimitiveSource("tag-chip.tsx")).not.toContain("onTagConfigure");
  });

  it("TagChipGroup wraps without fixed height", () => {
    const color = hashTagColor("tag.todo");
    const html = renderToStaticMarkup(
      createElement(TagChipGroup, {
        tags: [
          { id: "t1", name: "todo", state: "live", color },
          { id: "t2", name: "urgent", state: "live", color },
          { id: "t3", name: "work", state: "live", color },
        ],
      }),
    );
    expect(html).toContain('data-tag-chip-group="true"');
    expect(html).toContain("flex-wrap");
    // As wide as it is given: where it shares a line with words, that line's
    // rule caps it (`.kb-text-trailing`).
    expect(html).not.toMatch(/max-w-\[|\d+rem/);
    expect(html).not.toMatch(/\bh-6\b/);
    expect(html).not.toMatch(/h-\[\d+px\]/);
  });

  it("TagChip paints the colour its tag carries", () => {
    const html = renderToStaticMarkup(
      createElement(TagChip, {
        tag: {
          id: "tag.todo",
          name: "todo",
          state: "live",
          color: "#112233",
        },
      }),
    );
    expect(html).toContain(tagChipColors("#112233").color);
  });

  it("FieldRow shows mismatch warning icon when flagged", () => {
    const html = renderToStaticMarkup(
      createElement(FieldRow, {
        depth: 0,
        icon: fieldGlyphOf("number"),
        label: "count",
        mismatch: true,
        children: createElement("span", null, "abc"),
      }),
    );
    expect(html).toContain('data-field-mismatch="true"');
    expect(html).toContain("data-mismatch-warning");
  });

  it("FieldRow is reused by Settings via PrefFieldRow depth −1 anatomy", () => {
    const outlineHtml = renderToStaticMarkup(
      createElement(FieldRow, {
        depth: 0,
        icon: fieldGlyphOf("text"),
        label: "status",
        children: createElement("span", null, "doing"),
      }),
    );
    const prefHtml = renderToStaticMarkup(
      createElement(FieldRow, {
        depth: -1,
        icon: CircleHalfIcon,
        label: "theme",
        children: createElement("span", null, "system"),
      }),
    );
    expect(outlineHtml).toContain('data-field-row="true"');
    expect(outlineHtml).toContain("status");
    // One indent step for an outline field, none for a settings row — the
    // indent is space before the row, so the row's own box is undecorated at
    // its left edge either way.
    expect(outlineHtml).toMatch(/margin-left:\s*calc\(1 \* var\(--kb-indent\)\)/);
    expect(prefHtml).toMatch(/margin-left:\s*calc\(0 \* var\(--kb-indent\)\)/);
    expect(prefHtml).toContain("theme");
    // Label rides the shared type scale rather than restating it, so a label
    // and the node text next to it can never drift apart again.
    expect(outlineHtml).toContain("kb-text");
    expect(prefHtml).toContain("kb-text");
    expect(outlineHtml).not.toContain("text-[14.5px]");
    expect(prefHtml).not.toContain("text-[14.5px]");
  });

  it("surface modules import the single shared row/chip/field components", () => {
    expect(importsFromKit(readOutlineSource("node-block.tsx"), "NodeRow")).toBe(true);
    expect(readPrimitiveSource("node-text-host.tsx")).toMatch(/from "\.\/tag-chip"/);
    // A reference is a NodeLinkRow, the kit's row for a node a page lists,
    // drawn with the one NodeRow and TagChip.
    expect(importsFromKit(readOutlineSource("references-section.tsx"), "NodeLinkRow")).toBe(true);
    expect(readPrimitiveSource("node-link-row.tsx")).toMatch(/from "\.\/node-row"/);
    expect(readPrimitiveSource("node-link-row.tsx")).toMatch(/from "\.\/tag-chip"/);
    expect(importsFromKit(readOutlineSource("field-value.tsx"), "NodeRow")).toBe(true);
    expect(importsFromKit(readOutlineSource("zoomed-root-header.tsx"), "TagChipGroup")).toBe(true);
    expect(importsFromKit(readOutlineSource("field-value.tsx"), "TagChip\\w*")).toBe(true);
    expect(importsFromKit(readOutlineSource("fields-section.tsx"), "FieldRow")).toBe(true);
    // W8b + import/no-cycle: query results render via the shared NodeBlock, so
    // the recursive node<->query pair must not be a static import cycle. The
    // renderer is inverted (node-block passes renderNode into query-results).
    expect(readOutlineSource("query-results.tsx")).not.toMatch(/from "\.\/node-block"/);
    expect(readOutlineSource("node-block.tsx")).toMatch(/from "\.\/query-results"/);
    expect(readOutlineSource("schema-section.tsx")).toMatch(/from "\.\/linked-row"/);
    expect(importsFromKit(readOutlineSource("linked-row.tsx"), "NodeLinkRow")).toBe(true);
  });

  it("tag render path is TagChip only — no inline striped duplicate (i10 item 3)", () => {
    const content = readPrimitiveSource("node-text-host.tsx");
    expect(content).toMatch(/from "\.\/tag-chip"/);
    expect(content).toMatch(/BoundNodeTagChips/);
    // No second ad-hoc tag markup / hardcoded chip sizes in the content row.
    expect(content).not.toMatch(/text-\[1[01]px\].*tag|tag.*text-\[1[01]px\]/i);
    expect(content).not.toMatch(/striped/);
    expect(readPrimitiveSource("tag-chip.tsx")).toContain("kb-tag");
    expect(readPrimitiveSource("tag-chip.tsx")).not.toMatch(/text-\[\d+px\]/);
  });

  it("node-block encodes §1.3 guide-line metrics (indent+2, left-[9px], w-5, bottom-2)", () => {
    const src = readOutlineSource("node-block.tsx");
    // The offset itself lives with the rest of the indent geometry.
    expect(src).toMatch(/guideLineStyle\(depth\)/);
    const indent = readFileSync(path.join(kitDir, "lib/indent.ts"), "utf8");
    expect(indent).toMatch(/var\(--kb-indent\)/);
    expect(indent).toMatch(/\+ 2px/);
    expect(src).toContain("left-[9px]");
    expect(src).toContain("w-5");
    expect(src).toContain("bottom-2");
  });
});
