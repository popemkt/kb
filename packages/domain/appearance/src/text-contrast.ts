/**
 * How far the page's words stand from its ground (DESIGN-UI.md → Design
 * tokens → Inks → Text contrast): a setting of core's node, a ref to one of
 * its field's children. A level moves every design system's four inks by one
 * rule (`design-system.css`), so it belongs to none of them.
 */
import { firstRef, SYSTEM_IDS, type KbNode, type NodeId } from "@kb/model";

export const TEXT_CONTRASTS = ["soft", "standard", "strong"] as const;
export type TextContrast = (typeof TEXT_CONTRASTS)[number];

/** The option node naming each level: a child of `sys.f.text-contrast`. */
export const TEXT_CONTRAST_OPTION_IDS: Readonly<Record<TextContrast, NodeId>> = {
  soft: "sys.text-contrast.soft",
  standard: "sys.text-contrast.standard",
  strong: "sys.text-contrast.strong",
};

/**
 * The level core's settings (`core`, its node's props) choose; where they
 * choose none, the inks as the design system says them, or strong on a
 * device that asks for more contrast (`asksForMore`).
 */
export function textContrastChoice(
  core: KbNode["props"] | undefined,
  asksForMore: boolean,
): TextContrast {
  const chosen = core === undefined ? undefined : firstRef(SYSTEM_IDS.textContrastField)(core);
  return (
    TEXT_CONTRASTS.find((level) => TEXT_CONTRAST_OPTION_IDS[level] === chosen) ??
    (asksForMore ? "strong" : "standard")
  );
}
