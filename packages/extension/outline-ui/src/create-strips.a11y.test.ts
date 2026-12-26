/**
 * i10 item 5 — the outline's create strips: keyboard-reachable buttons. Every
 * add row is the one ghost row (DESIGN-UI.md → Outline layout, "A ghost row
 * is an add row"), which is the kit's `AddRow`; what that is and does is held
 * beside it (`add-row.test.tsx` in `@kb/ui-sdk`).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const outlineDir = path.dirname(fileURLToPath(import.meta.url));
const read = (file: string) => readFileSync(path.join(outlineDir, file), "utf8");

describe("outline create strips a11y (i10 item 5)", () => {
  it("the ghost row is the kit's add row", () => {
    expect(read("ghost-row.tsx")).toContain("<AddRow");
  });

  it("every add row is the ghost row, with a label", () => {
    for (const file of ["frame-view-slot.tsx", "outline-editor.tsx", "query-results.tsx"]) {
      expect(read(file), file).toMatch(/<GhostRow[^>]*label="[^"]+"/);
    }
  });
});
