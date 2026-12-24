import { eslintCompatPlugin } from "@oxlint/plugins";
import { noRawDesignValueRule } from "./rules/no-raw-design-value.ts";
import { noRawRevealRule } from "./rules/no-raw-reveal.ts";

/**
 * kb's own rules for the classes UI code writes: it names design-system
 * steps, never raw values (`DESIGN-UI.md` → Design tokens), and hides an
 * action until hover through the kit's `Reveal`, never by hand.
 */
const designTokensPlugin = eslintCompatPlugin({
  meta: { name: "design-tokens" },
  rules: {
    "no-raw-design-value": noRawDesignValueRule,
    "no-raw-reveal": noRawRevealRule,
  },
});

export default designTokensPlugin;
