import { RuleTester } from "oxlint/plugins-dev";

import { noRawRevealRule } from "./no-raw-reveal.ts";

const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "tsx" } },
});
const errors = [{ messageId: "rawReveal" }];

tester.run("design-tokens/no-raw-reveal", noRawRevealRule, {
  valid: [
    // Hidden with no box to show it: a fade the code turns on, a spent control.
    { code: `const c = <div className={cn("transition-opacity", fading && "opacity-0")} />;` },
    { code: `const c = <button className="text-ui disabled:opacity-0" />;` },
    // A box's hover dims, brightens or hides what is seen at rest.
    { code: `const c = <b className="opacity-40 group-hover/node:opacity-70" />;` },
    { code: `const c = <b className={cn("opacity-60", "group-hover/tag:opacity-0")} />;` },
    // Two elements of one tree are two class lists.
    {
      code: `const c = <i className="opacity-0"><b className="group-hover/tag:opacity-100" /></i>;`,
    },
    // The kit's own way.
    { code: `const c = <Reveal by="value" touch="focus"><b /></Reveal>;` },
  ],
  invalid: [
    {
      name: "one string",
      code: `const c = <b className="opacity-0 group-hover/value:opacity-100 focus-visible:opacity-100" />;`,
      errors,
    },
    {
      name: "an unnamed group, and a partial opacity",
      code: `const c = "opacity-0 group-hover:opacity-60";`,
      errors,
    },
    {
      name: "the strings of one call, one of them behind a condition",
      code: `const c = <b className={cn("opacity-0 transition", on && "group-focus-within/tag:opacity-100")} />;`,
      errors,
    },
    {
      name: "a template",
      code: "const c = `opacity-0 ${size} group-hover/tab:opacity-100`;",
      errors,
    },
  ],
});
