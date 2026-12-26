import { defineRule, type ESTree } from "@oxlint/plugins";

/**
 * Policy: an action its box shows on hover is hidden by the kit's `Reveal`
 * (`DESIGN-UI.md` → Outline layout → A quiet action shows and presses
 * together).
 *
 * `opacity-0` hides a control from the eye only: it still takes a press, and
 * where nothing hovers it is never shown, so a tap on blank space can remove
 * a value. `Reveal` hides it from both, and names how it shows on a touch
 * screen. This rule rejects a class list that hides at rest (`opacity-0`)
 * and shows on a box's hover or focus (`group-hover:opacity-100`), whether
 * it is one string or the strings of one call (`cn("opacity-0", …)`).
 *
 * A class list that hides with no box to show it (a fade the code turns on,
 * `disabled:opacity-0`), or that a box's hover hides or dims, passes.
 */

/** A class that hides what wears it at rest. */
const HIDES = /(?:^|\s)opacity-0(?=\s|$)/;
/** A class that shows what wears it while its box, or a named one, is hovered or holds focus. */
const SHOWS_ON_BOX =
  /(?:^|\s)group-(?:hover|focus-within|focus)(?:\/[\w-]+)?:opacity-(?!0(?:\s|$))/;

/** The node a string's classes are one list with: the outermost call or template that takes it, else itself. */
function listOf(node: ESTree.Node): ESTree.Node {
  let list = node;
  for (let at: ESTree.Node | null = node.parent; at !== null; at = at.parent) {
    if (at.type === "CallExpression" || at.type === "TemplateLiteral") list = at;
    else if (at.type === "JSXAttribute" || at.type.endsWith("Statement")) break;
  }
  return list;
}

export const noRawRevealRule = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Disallow hiding an action until hover outside the kit's `Reveal`." },
    messages: {
      rawReveal:
        "`opacity-0` shown by a group's hover still takes a press while it is hidden. Wrap the action in `Reveal` (`@kb/ui-sdk`) — DESIGN-UI.md → Outline layout → A quiet action shows and presses together.",
    },
  },
  createOnce(context) {
    let lists = new Map<ESTree.Node, string>();
    const collect = (node: ESTree.Node, text: string) => {
      const list = listOf(node);
      lists.set(list, `${lists.get(list) ?? ""} ${text}`);
    };
    return {
      before() {
        lists = new Map();
      },
      Literal(node) {
        if (typeof node.value === "string") collect(node, node.value);
      },
      TemplateElement(node) {
        collect(node, node.value.cooked ?? node.value.raw);
      },
      "Program:exit"() {
        for (const [node, classes] of lists) {
          if (HIDES.test(classes) && SHOWS_ON_BOX.test(classes)) {
            context.report({ node, messageId: "rawReveal" });
          }
        }
      },
    };
  },
});
