/**
 * What stands over a page's backdrop and wears its halo, and what lies clear
 * of it (DESIGN-UI.md → Page-head backdrops → The words over a backdrop
 * read), as the classes `tokens.css` draws by.
 */

/**
 * On a box whose words stand over a page's backdrop: they wear the halo
 * (`tokens.css`). A box says so itself, and is not found as what follows the
 * head's space: with a sibling rule on a page, a row added to it has the
 * browser style the whole page again.
 */
export const OVER_BACKDROP_CLASS = "kb-over-backdrop";

/** How many rows of a list a page's backdrop reaches at most, on the page or under one open row. */
const ROWS_OVER_BACKDROP = 20;

/**
 * The class of the row at `at` in its list, by whether a page's backdrop may
 * reach it. The rows past the last it reaches lie below the tallest one's
 * foot (`backdrop-point.contract.test.tsx`) and wear no halo, so a long page
 * scrolls at the cost it had without one. A list says which of its rows
 * those are, and no rule counts them: with a counting rule, a row added has
 * the browser style every row of its list again.
 */
export function backdropClassAt(at: number): string | undefined {
  return at < ROWS_OVER_BACKDROP ? undefined : "kb-clear-of-backdrop";
}
