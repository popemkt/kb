/**
 * i10 item 5 — the outline's create strips: keyboard-reachable buttons. Every
 * add row is the one ghost row (DESIGN-UI.md → Outline layout, "A ghost row
 * is an add row"), and it is the kit's `AddRow`, so that is where they are
 * buttons.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const outlineDir = path.dirname(fileURLToPath(import.meta.url));
const kitDir = path.resolve(outlineDir, "../../../kit/ui-sdk/src/components");
const read = (file: string) => readFileSync(path.join(outlineDir, file), "utf8");

describe("outline create strips a11y (i10 item 5)", () => {
  it("the ghost row is a keyboard-reachable, labelled button", () => {
    expect(read("ghost-row.tsx")).toContain("<AddRow");
    const ghost = readFileSync(path.join(kitDir, "add-row.tsx"), "utf8");
    expect(ghost).toContain('role="button"');
    // A stop while its row's controls are: the page's own always is.
    expect(ghost).toContain("tabIndex={tab}");
    expect(ghost).toContain("const tab = useRowTab();");
    expect(ghost).toContain("aria-label={label}");
    // It keeps the page's focus ring.
    expect(ghost).not.toContain("outline-none");
    expect(ghost).toMatch(/e\.key !== "Enter" && e\.key !== " "/);
  });

  it("the ghost row hides what it says by Reveal, or draws it at rest", () => {
    const ghost = readFileSync(path.join(kitDir, "add-row.tsx"), "utf8");
    expect(ghost).toContain('const by = atRest ? null : "ghost";');
    expect(ghost.match(/<Reveal by=\{by\} touch="focus"/g) ?? []).toHaveLength(2);
    expect(ghost).not.toMatch(/text-[a-z-]+\/0/);
  });

  it("every add row is the ghost row, with a label", () => {
    for (const file of ["frame-view-slot.tsx", "outline-editor.tsx", "query-results.tsx"]) {
      expect(read(file), file).toMatch(/<GhostRow[^>]*label="[^"]+"/);
    }
  });
});
