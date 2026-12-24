/**
 * Where a point is on the page (DESIGN-UI.md → The atlas). The component that
 * reads a point marks the box it draws the contributions in, so the page
 * itself says where it can be added to: an atlas measures the marks and
 * draws no picture of its own to keep in step. A family marks the points it
 * declares the same way.
 */
// GAP [[01MAMF2JCMYQGV7SQMN8874DSY]] nothing checks that a page point has a mark.
const POINT_MARK_ATTR = "data-kb-point";

/** The attribute that marks a box as where `points` are drawn; one box may draw several. */
export function pointMark(
  ...points: readonly { readonly name: string }[]
): Readonly<Record<string, string>> {
  return { [POINT_MARK_ATTR]: points.map(({ name }) => name).join(" ") };
}

/** Every marked box. */
export const POINT_MARK_SELECTOR = `[${POINT_MARK_ATTR}]`;

/** The points a marked box draws. */
export function pointsMarkedOn(element: Element): readonly string[] {
  return (element.getAttribute(POINT_MARK_ATTR) ?? "").split(" ").filter((name) => name !== "");
}
