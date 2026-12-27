import { readFileSync } from "node:fs";

import { defineRule, type ESTree } from "@oxlint/plugins";

/**
 * Policy: a component names a design-system step, never a value.
 *
 * kb's UI tokens have three layers (`DESIGN-UI.md` → Design tokens):
 * the design system declares values, a Tailwind `@theme` bridge exposes them as
 * utilities, and components use those utilities. This rule rejects, in any
 * string a UI module writes, the forms that compile but skip the bridge:
 *
 * - an arbitrary font size, in any data type Tailwind reads as a size —
 *   length, percentage, absolute-size, relative-size — untyped or typed, in
 *   `[…]` or `(…)` form (`text-[11px]`, `text-[large]`,
 *   `text-(percentage:--x)`); an arbitrary colour (`text-[color:…]`) is not
 *   a size and passes;
 * - an arbitrary shadow (`shadow-[…]`), and the shadow families the bridge
 *   does not own (`drop-shadow-*`, `inset-shadow-*`, `text-shadow-*`);
 * - an arbitrary radius (`rounded-[5px]`, `rounded-t-[2px]`);
 * - a Tailwind palette colour (`bg-amber-500`, `text-white`);
 * - a focus mark of its own: a ring, an outline, a border or a shadow under
 *   a focus variant (`focus-visible:ring-2`, `focus-within:border-primary`),
 *   where the page's one rule draws the ring;
 * - a fade of its own for what cannot act: any opacity under a `disabled`
 *   condition (`disabled:opacity-50`, `has-disabled:opacity-50`,
 *   `opacity-40 enabled:opacity-100`), where one utility owns the amount
 *   (`disabled:kb-idle`). A control that hides while it cannot act does not
 *   fade: it is `disabled:invisible`;
 * - a see-through panel, a surface that words are read on (`bg-popover/95`,
 *   `bg-card/90`, `bg-sidebar/80`). The page's own ground may be a share: it
 *   is a scrim, and what is read stands on a panel over it
 *   (`bg-background/60`);
 * - a see-through ink: words or a mark set in a share of a colour, by name
 *   or by its variable (`text-foreground/40`, `fill-foreground/60`,
 *   `stroke-foreground/40`, `text-(--foreground)/40`), or in none of it
 *   (`text-transparent`), whose contrast is whatever lies under it. A
 *   ground, a border and an underline may be a share of one
 *   (`bg-foreground/5`, `decoration-primary/40`). So may a shape filled in
 *   any colour that is not named an ink, as the area under a line is
 *   (`fill-primary/15`, `fill-popover/70`). A hairline that is a stroke is
 *   `stroke-border`;
 * - a hex colour literal (`#fff`, `bg-[#123456]`), in component modules only —
 *   `lib/` legitimately holds colour data such as the tag-colour hash.
 *
 * It does not ask whether a class emits CSS at all. A Tailwind default step
 * the bridge resets (`text-sm`, `shadow-xl`, `rounded-3xl`, bare `rounded`)
 * compiles to nothing; that is liveness, and Tailwind answers it in the
 * harness (`harness/tests/ui-utilities-live.test.ts`). One owner per question.
 */

const MESSAGES = {
  arbitraryTextSize:
    "`{{cls}}` is an arbitrary font size. Use a type step (`text-label`, `text-meta`, …) — DESIGN-UI.md → Design tokens → Type scale.",
  rawShadow:
    "`{{cls}}` bypasses the elevation levels. Use `shadow-<level>` (`edge`, `raised`, `lifted`, `floating`, `overlay`, `modal`) — DESIGN-UI.md → Design tokens → Elevation.",
  rawRadius:
    "`{{cls}}` is an arbitrary radius. Use a step: `rounded-xs`, `rounded-sm`, `rounded-md`, … — DESIGN-UI.md → Design tokens.",
  paletteColor:
    "`{{cls}}` is a Tailwind palette colour, outside the design system. Use a palette token (`text-warning`, `bg-scrim/30`, …).",
  rawFocusRing:
    "`{{cls}}` draws a focus mark of its own. Leave it to the one on `:focus-visible` (`index.css`); a box that draws the focus of what it holds takes `kb-ring` — DESIGN-UI.md → Design tokens → Focus.",
  rawIdleFade:
    "`{{cls}}` fades what cannot act by an amount of its own. Use `kb-idle` under the condition (`disabled:kb-idle`), or `disabled:invisible` for what hides — DESIGN-UI.md → Design tokens → Inks.",
  seeThroughPanel:
    "`{{cls}}` lets what is behind a panel show through its words. Use the surface whole (`bg-popover`, `bg-card`, `bg-sidebar`) — DESIGN-UI.md → Design tokens → Elevation.",
  seeThroughInk:
    "`{{cls}}` is a see-through ink. Use the ink of its role: `text-foreground`, `text-muted-foreground`, `text-faint-foreground`, or `text-mark-foreground` for an icon; for a shape that is a ground, a ground's colour (`fill-muted`, `fill-primary/15`); for a hairline, `stroke-border`; to hide a control, `Reveal` — DESIGN-UI.md → Design tokens → Inks.",
  hexColor:
    "`{{hex}}` is a raw colour. Components read colour from the design system: a palette utility, or `readTokenColor` on canvas.",
} as const;

type MessageId = keyof typeof MESSAGES;

const HUES =
  "slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose";
const COLOR_UTILITIES =
  "bg|text|border|border-[xytrblse]|ring|ring-offset|outline|fill|stroke|from|via|to|decoration|divide|accent|caret|placeholder|shadow";

/** The CSS keywords Tailwind reads as a font size (absolute- and relative-size). */
const SIZE_KEYWORDS =
  "xx-small|x-small|small|medium|large|x-large|xx-large|xxx-large|larger|smaller";
const ARBITRARY_TEXT_SIZE = new RegExp(
  [
    // typed, either form: text-[length:…], text-(percentage:--x), …
    String.raw`^text-[[(](?:length|percentage|absolute-size|relative-size):`,
    // untyped bracket value that is a number, a function of lengths, or a
    // keyword. Every alternative matches a prefix or allows a trailing
    // `/<leading>` modifier, since `text-[large]/5` is still a raw size.
    String.raw`^text-\[(?:[-+]?[\d.]|calc\(|clamp\(|min\(|max\(|(?:${SIZE_KEYWORDS})\](?:\/\S+)?$)`,
  ].join("|"),
);
const RAW_SHADOW = /^(?:shadow-[[(]|(?:drop|inset|text)-shadow(?:[-/]|$))/;
const RAW_RADIUS = /^rounded(?:-(?:[trblse]|tl|tr|bl|br|ss|se|es|ee))?-[[(]/;
const PALETTE_COLOR = new RegExp(
  `^(?:${COLOR_UTILITIES})-(?:white|black|(?:${HUES})-\\d{2,3})(?:/.*)?$`,
);
/** A ring, an outline, a border or a shadow under a focus variant, whatever else is asked for with it. */
const FOCUS_RING =
  /(?:^|[:-])focus(?:-visible|-within)?\]?(?:\/[\w-]+)?:(?:[^:]+:)*!?(?:(?:inset-)?(?:ring|shadow)|outline|border)(?:-|!?$)/;
/** Any opacity under a condition that asks whether a control can act: `disabled:`, `has-disabled:`, `data-[disabled]:`, `enabled:`. */
const IDLE_FADE = /(?:dis|en)abled.*:!?opacity-/;
const SEE_THROUGH_PANEL = /^bg-(?:popover|card|sidebar)\//;
/** The colours the bridge exposes to `text-*`, by name; a type step's `/N` is its line height, and no ink. */
const COLORS: ReadonlySet<string | undefined> = new Set(
  readFileSync(new URL("../../../../packages/app/ui/src/index.css", import.meta.url), "utf8")
    .matchAll(/^\s*--color-([\w-]+):/gm)
    .map((m) => m[1]),
);
/** A colour that is an ink wherever it is used, as its name says: `foreground`, `muted-foreground`, or what is inherited. */
const INK = /(?:^|-)foreground$|^current$/;
/** What may paint an ink, the colour, and the share of it: `text-primary/60`, `fill-(--foreground)/40`, `text-[color:var(--x)]/40`. */
const INK_SHARE = /^(text|fill|stroke)-([\w-]+|\(.+\)|\[.+\])\/[^/]+$/;
const HEX = /(?:^|[\s[(,:"'])(#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{3,4}))(?=$|[\s\]),;"'])/gi;

/** The utility a class names, without its variants (`dark:hover:`) or `!`. */
function utilityOf(token: string): string {
  let depth = 0;
  let start = 0;
  for (let i = 0; i < token.length; i++) {
    const ch = token[i];
    if (ch === "[" || ch === "(") depth++;
    else if (ch === "]" || ch === ")") depth--;
    else if (ch === ":" && depth === 0) start = i + 1;
  }
  return token.slice(start).replace(/^!|!$/g, "");
}

/** Words in a share of a colour or none of it, or a mark drawn in a share as a line, or as a shape in an ink. A shape in any other colour is a ground. */
function isSeeThroughInk(utility: string): boolean {
  if (/^text-(?:transparent|\[(?:color:)?transparent\])$/.test(utility)) return true;
  const [, paints, color] = INK_SHARE.exec(utility) ?? [];
  if (paints === undefined || color === undefined) return false;
  // A name that is no colour is a type step, and its `/N` its line height.
  if (/^\w/.test(color) && color !== "current" && !COLORS.has(color)) return false;
  const name = /--(?:color-)?([\w-]+)/.exec(color)?.[1] ?? color;
  return paints !== "fill" || INK.test(name);
}

/** What is wrong with a class for the condition it is under, whatever else is asked for with it. */
function conditionProblem(token: string): MessageId | null {
  if (FOCUS_RING.test(token)) return "rawFocusRing";
  if (IDLE_FADE.test(token)) return "rawIdleFade";
  return null;
}

function classProblem(utility: string): MessageId | null {
  if (ARBITRARY_TEXT_SIZE.test(utility)) return "arbitraryTextSize";
  if (RAW_SHADOW.test(utility)) return "rawShadow";
  if (RAW_RADIUS.test(utility)) return "rawRadius";
  if (PALETTE_COLOR.test(utility)) return "paletteColor";
  if (SEE_THROUGH_PANEL.test(utility)) return "seeThroughPanel";
  if (isSeeThroughInk(utility)) return "seeThroughInk";
  return null;
}

/**
 * A module that draws UI: anything under a `components/` folder, and a `.tsx`
 * module of a family's browser half (`@kb/<family>-ui`), which is flat under
 * its `src/`, so its components have no folder of their own.
 */
function isComponentModule(filename: string): boolean {
  return (
    /[\\/]components[\\/]/.test(filename) ||
    /[\\/]extension[\\/][^\\/]+-ui[\\/]src[\\/].+\.tsx$/.test(filename)
  );
}

export const noRawDesignValueRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow raw font sizes, shadows, radii and colours in UI code; use the design-system tokens.",
    },
    messages: MESSAGES,
  },
  createOnce(context) {
    const check = (node: ESTree.Node, text: string) => {
      for (const token of text.split(/\s+/)) {
        if (token.length === 0) continue;
        const utility = utilityOf(token);
        const messageId = conditionProblem(token) ?? classProblem(utility);
        if (messageId !== null) context.report({ node, messageId, data: { cls: token } });
      }
      if (!isComponentModule(context.filename)) return;
      for (const match of text.matchAll(HEX)) {
        context.report({ node, messageId: "hexColor", data: { hex: match[1] ?? match[0] } });
      }
    };
    return {
      Literal(node) {
        if (typeof node.value === "string") check(node, node.value);
      },
      TemplateElement(node) {
        check(node, node.value.cooked ?? node.value.raw);
      },
    };
  },
});
