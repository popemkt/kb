/**
 * `renderText`: a docs template's refs rendered as words, each as
 * `@kb/model`'s `refName` reads it. It reads tokens as `@kb/model`'s
 * mention.ts reads them from the inline grammar, so it sees exactly the tokens the
 * `:node/mentions` facts see — the rendering half of the extraction
 * property in model's `mention.property.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { isNodeIdShaped, type KbNode } from "@kb/model";
import { renderText, type TemplateContext } from "../src/template.ts";

function context(nodes: Array<Pick<KbNode, "id" | "text">>): TemplateContext {
  return {
    shown: [],
    nodes: new Map(
      nodes.map((n) => [n.id, { ...n, props: {}, children: [], createdAt: "", updatedAt: "" }]),
    ),
    fieldIdByName: () => undefined,
  };
}

/** A target's text, which holds no markup, so its plain reading is itself. */
const nameOf = (id: string) =>
  `<${Array.from({ length: id.length }, (_, at) => id.charCodeAt(at)).join(" ")}>`;

describe("renderText", () => {
  test("a stray [ before a token does not swallow it", () => {
    const ctx = context([{ id: "a", text: "Alpha" }]);
    expect(renderText("[[[a]]", ctx)).toBe("[Alpha");
    expect(renderText("the [[ trigger; a typed [[a|label]] still", ctx)).toBe(
      "the [[ trigger; a typed label still",
    );
  });

  test("renders each token as its label, trimmed, else its target's name, else the word deleted, or the words it was typed as; text between is kept", () => {
    const mintedArb = fc.stringMatching(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    const idArb = fc.oneof(fc.stringMatching(/^[a-z0-9._-]{1,8}$/), mintedArb);
    // No backtick either: inline code around a token makes it code, not a ref.
    const plainArb = fc.string({ maxLength: 12 }).filter((s) => !/[[\]|`]/.test(s));
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            id: idArb,
            // A blank label (`[[id|]]`, `[[id| ]]`) renders like no label at all.
            label: fc.option(plainArb, { nil: undefined }),
            known: fc.boolean(),
          }),
          { maxLength: 10 },
        ),
        fc.array(plainArb, { minLength: 11, maxLength: 11 }),
        (tokens, gaps) => {
          const known = tokens
            .filter((t) => t.known)
            .map((t) => ({ id: t.id, text: nameOf(t.id) }));
          const ctx = context(known);
          const has = new Set(known.map((n) => n.id));
          let text = gaps[0] ?? "";
          let expected = gaps[0] ?? "";
          tokens.forEach((t, i) => {
            text +=
              (t.label === undefined ? `[[${t.id}]]` : `[[${t.id}|${t.label}]]`) +
              (gaps[i + 1] ?? "");
            const trimmed = t.label?.trim() ?? "";
            const named = trimmed === "" ? undefined : trimmed;
            const unnamed = isNodeIdShaped(t.id) ? "deleted" : t.id;
            expected += (named ?? (has.has(t.id) ? nameOf(t.id) : unnamed)) + (gaps[i + 1] ?? "");
          });
          expect(renderText(text, ctx)).toBe(expected);
        },
      ),
      { numRuns: 300 },
    );
  });
});
