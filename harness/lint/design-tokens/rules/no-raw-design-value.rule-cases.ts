import { RuleTester } from "oxlint/plugins-dev";

import { noRawDesignValueRule } from "./no-raw-design-value.ts";

const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "tsx" } },
});
const COMPONENT = "/repo/packages/app/ui/src/components/ontology/member-row.tsx";
const LIB = "/repo/packages/app/ui/src/lib/tag-color.ts";
/** A family's browser half is flat under its `src/`: its `.tsx` modules are its components. */
const HALF_COMPONENT = "/repo/packages/extension/outline-ui/src/node-block.tsx";
const HALF_LIB = "/repo/packages/extension/outline-ui/src/value-kind.ts";

const at = (messageId: string) => ({ messageId });

tester.run("design-tokens/no-raw-design-value", noRawDesignValueRule, {
  valid: [
    { code: `const c = "text-label font-medium text-faint-foreground";`, filename: COMPONENT },
    // A share of a colour is a ground's, a border's, an underline's or a caret's; a stroke's hairline is a token.
    {
      code: `const c = "bg-foreground/5 border-primary/40 stroke-border decoration-foreground/40 caret-foreground/70";`,
      filename: COMPONENT,
    },
    // A shape is a ground in a surface's colour, in a hue, and in a colour that is data.
    {
      code: `const c = "fill-popover/70 fill-(--popover)/70 fill-muted fill-primary/15 fill-success/10 fill-destructive/10 fill-(--node-hue)/20";`,
      filename: COMPONENT,
    },
    // A type step's `/N` is its line height.
    { code: `const c = "text-label/5 text-meta/[1.4]";`, filename: COMPONENT },
    {
      code: `const c = <div className="text-meta leading-4 shadow-overlay rounded-xs" />;`,
      filename: COMPONENT,
    },
    {
      code: 'const c = `hover:shadow-raised ${open ? "rounded-md" : "rounded-full"}`;',
      filename: COMPONENT,
    },
    {
      code: `const c = "shadow-none transition-shadow bg-scrim/30 bg-knob text-warning";`,
      filename: COMPONENT,
    },
    { code: `const c = "leading-[1.4] min-w-[200px] text-left";`, filename: COMPONENT },
    // An arbitrary colour is not a size.
    { code: `const c = "text-[color:var(--x)] text-(color:--x) text-(--x)";`, filename: COMPONENT },
    // Liveness is not this rule's question: reset defaults are the harness's.
    {
      code: `const c = "text-sm text-sm/6 shadow shadow-xl rounded rounded-3xl";`,
      filename: COMPONENT,
    },
    // Colour data outside components (the tag-colour hash) is not UI styling.
    { code: `const PALETTE = ["#ef4444", "#f97316"];`, filename: LIB },
    { code: `const PALETTE = ["#ef4444", "#f97316"];`, filename: HALF_LIB },
    // The page draws the focus ring: a control gives its own words a stronger ink, and moves the ring.
    {
      code: `const c = "focus-visible:opacity-100 focus:bg-primary/8 has-focus-visible:kb-ring -outline-offset-2 outline-none ring-2 ring-primary/60 hover:border-primary shadow-raised";`,
      filename: COMPONENT,
    },
    // What cannot act fades by the one utility, and what hides hides; an opacity that says anything else is not this.
    {
      code: `const c = "disabled:kb-idle has-disabled:kb-idle aria-disabled:kb-idle disabled:invisible enabled:hover:bg-foreground/5 hover:opacity-70 opacity-40";`,
      filename: COMPONENT,
    },
    // A scrim is the page's ground, seen through: what is read stands on a panel over it.
    {
      code: `const c = "bg-background/60 bg-muted/30 bg-accent/60 bg-popover bg-card bg-sidebar";`,
      filename: COMPONENT,
    },
    // A '#' that is not a colour: tag text, anchors.
    { code: `const t = "#todo and #gap"; const h = "#section-2";`, filename: COMPONENT },
  ],
  invalid: [
    {
      name: "untyped arbitrary font sizes: length, calc, percentage",
      code: `const c = "px-2 text-[11px] text-[0.8rem] text-[calc(1em+2px)] text-[120%]";`,
      filename: COMPONENT,
      errors: Array.from({ length: 4 }, () => at("arbitraryTextSize")),
    },
    {
      name: "a focus ring of a component's own, as a ring and as an outline",
      code: `const c = "focus-visible:ring-2 focus-visible:ring-primary/60 focus:ring-1 focus-visible:outline focus-visible:outline-primary focus:outline-none group-focus-visible/row:ring-2 has-[:focus-visible]:ring-2 has-focus-visible:outline-2";`,
      filename: COMPONENT,
      errors: Array.from({ length: 9 }, () => at("rawFocusRing")),
    },
    {
      name: "a focus mark by any other means: an inner ring, a border, a shadow",
      code: `const c = "focus-visible:inset-ring-2 focus:border-primary focus-visible:border-ring focus-visible:shadow-floating focus-within:border-primary focus-within:!border-ring group-focus-within/x:border-b-2 peer-focus:border [&:focus]:shadow-raised";`,
      filename: COMPONENT,
      errors: Array.from({ length: 9 }, () => at("rawFocusRing")),
    },
    {
      name: "a fade of its own for what cannot act, by any condition that says so",
      code: `const c = "disabled:opacity-40 has-disabled:opacity-50 aria-disabled:opacity-[0.35] group-disabled/x:opacity-30 data-[disabled]:opacity-50 has-[:disabled]:opacity-50 [&:disabled]:!opacity-50 md:disabled:opacity-0 enabled:opacity-100";`,
      filename: COMPONENT,
      errors: Array.from({ length: 9 }, () => at("rawIdleFade")),
    },
    {
      name: "a fade of its own in a class list kept outside a component",
      code: `const BUTTON = "rounded-md px-3 text-ui disabled:opacity-50";`,
      filename: LIB,
      errors: [at("rawIdleFade")],
    },
    {
      name: "a panel that lets what is behind it show through",
      code: `const c = "bg-popover/95 hover:bg-popover/80 bg-card/90 bg-sidebar/80";`,
      filename: COMPONENT,
      errors: Array.from({ length: 4 }, () => at("seeThroughPanel")),
    },
    {
      name: "arbitrary font size behind variants, in JSX",
      code: `const c = <span className="md:hover:text-[0.8rem]" />;`,
      filename: COMPONENT,
      errors: [at("arbitraryTextSize")],
    },
    {
      name: "size keywords: absolute-size and relative-size",
      code: `const c = "text-[large] text-[smaller] text-[xx-large]";`,
      filename: COMPONENT,
      errors: Array.from({ length: 3 }, () => at("arbitraryTextSize")),
    },
    {
      name: "arbitrary font sizes carrying a leading modifier",
      code: `const c = "text-[large]/5 text-[xx-large]/6 text-[large]/[1.4] text-[medium]/none text-[11px]/5 text-[length:11px]/6";`,
      filename: COMPONENT,
      errors: Array.from({ length: 6 }, () => at("arbitraryTextSize")),
    },
    {
      name: "shadow families carrying an opacity modifier",
      code: `const c = "drop-shadow/50 shadow-[0_1px_red]/20";`,
      filename: COMPONENT,
      errors: [at("rawShadow"), at("rawShadow")],
    },
    {
      name: "typed arbitrary font sizes, bracket and paren forms",
      code: `const c = "text-[length:11px] text-(length:--size) text-[absolute-size:large] text-(percentage:--x) text-[relative-size:larger]";`,
      filename: COMPONENT,
      errors: Array.from({ length: 5 }, () => at("arbitraryTextSize")),
    },
    {
      name: "arbitrary shadows and the shadow families the bridge does not own",
      code: "const c = `shadow-[0_0_2px_red] dark:shadow-(--x) drop-shadow-lg inset-shadow-sm text-shadow-xs`;",
      filename: COMPONENT,
      errors: Array.from({ length: 5 }, () => at("rawShadow")),
    },
    {
      name: "arbitrary radii",
      code: `const c = "rounded-[5px] rounded-t-[2px] rounded-(--r)";`,
      filename: COMPONENT,
      errors: Array.from({ length: 3 }, () => at("rawRadius")),
    },
    {
      name: "Tailwind palette colours",
      code: `const c = "bg-amber-500/10 text-white dark:text-amber-400";`,
      filename: COMPONENT,
      errors: [at("paletteColor"), at("paletteColor"), at("paletteColor")],
    },
    {
      name: "palette colours are not UI styling anywhere, including lib",
      code: `const c = "bg-black/30";`,
      filename: LIB,
      errors: [at("paletteColor")],
    },
    {
      name: "words and marks in a share of an ink, of an accent, of whatever is inherited, or of nothing",
      code: `const c = "text-foreground/40 text-muted-foreground/80 text-primary/80 fill-foreground/70 text-current/60 text-transparent text-foreground/0";`,
      filename: COMPONENT,
      errors: Array.from({ length: 7 }, () => at("seeThroughInk")),
    },
    {
      name: "a mark drawn as a shape in a share of an ink, or as a line in a share of any colour",
      code: `const c = "fill-muted-foreground/60 fill-current/60 stroke-primary/40 stroke-foreground/40 stroke-current/40";`,
      filename: COMPONENT,
      errors: Array.from({ length: 5 }, () => at("seeThroughInk")),
    },
    {
      name: "a see-through ink named by its variable",
      code: `const c = "text-(--foreground)/40 text-(color:--foreground)/40 text-[color:var(--foreground)]/40 text-[var(--color-primary)]/[0.4] fill-(--foreground)/40 stroke-[var(--foreground)]/40 text-[color:transparent]";`,
      filename: COMPONENT,
      errors: Array.from({ length: 7 }, () => at("seeThroughInk")),
    },
    {
      name: "a see-through ink behind variants, with an arbitrary share, and outside a component",
      code: `const c = "hover:text-foreground/70 group-hover/x:text-foreground/[0.35]! placeholder:text-foreground/50";`,
      filename: LIB,
      errors: Array.from({ length: 3 }, () => at("seeThroughInk")),
    },
    {
      name: "hex colour literal and arbitrary hex class in a component",
      code: `const f = "#222"; const c = "bg-[#123456]";`,
      filename: COMPONENT,
      errors: [at("hexColor"), at("hexColor")],
    },
    {
      name: "hex colour literal in a family half's component",
      code: `const f = "#222";`,
      filename: HALF_COMPONENT,
      errors: [at("hexColor")],
    },
  ],
});
