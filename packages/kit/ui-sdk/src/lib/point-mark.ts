/**
 * Where a point, and each thing contributed to it, is on the page
 * (DESIGN-UI.md → The atlas). The component that reads a point marks the box
 * it draws the contributions in, and each contribution it draws there, so the
 * page itself says where it can be added to and which plugin a piece of it is
 * from: an atlas measures the marks and draws no picture of its own to keep
 * in step. A family marks the points it declares the same way.
 */
// GAP [[01MAMF2JCMYQGV7SQMN8874DSY]] nothing checks that a page point has a mark.
const POINT_MARK_ATTR = "data-kb-point";
const CONTRIBUTION_MARK_ATTR = "data-kb-contribution";

interface Named {
  readonly name: string;
}

/** One contribution at a point, by its id there. */
export interface MarkedContribution {
  readonly point: string;
  readonly id: string;
}

/** The attribute that marks a box as where `points` are drawn; one box may draw several. */
export function pointMark(...points: readonly Named[]): Readonly<Record<string, string>> {
  return { [POINT_MARK_ATTR]: points.map(({ name }) => name).join(" ") };
}

/**
 * The attribute that marks an element as what contribution `id` at `point`
 * draws; one element may show one at each of several points. An element that
 * takes no part in the layout (`display: contents`) is as large as what it
 * holds, so a mark never moves what it marks.
 */
export function contributionMark(
  ...shown: readonly (readonly [point: Named, id: string])[]
): Readonly<Record<string, string>> {
  return {
    [CONTRIBUTION_MARK_ATTR]: shown
      .map(([{ name }, id]) => `${name}=${encodeURIComponent(id)}`)
      .join(" "),
  };
}

/** Every marked box. */
export const POINT_MARK_SELECTOR = `[${POINT_MARK_ATTR}]`;

/** Every marked contribution. */
export const CONTRIBUTION_MARK_SELECTOR = `[${CONTRIBUTION_MARK_ATTR}]`;

function words(element: Element, attribute: string): readonly string[] {
  return (element.getAttribute(attribute) ?? "").split(" ").filter((word) => word !== "");
}

/** The points a marked box draws. */
export function pointsMarkedOn(element: Element): readonly string[] {
  return words(element, POINT_MARK_ATTR);
}

/** The contributions a marked element draws. */
export function contributionsMarkedOn(element: Element): readonly MarkedContribution[] {
  return words(element, CONTRIBUTION_MARK_ATTR).map((word) => {
    const at = word.indexOf("=");
    return { point: word.slice(0, at), id: decodeURIComponent(word.slice(at + 1)) };
  });
}
