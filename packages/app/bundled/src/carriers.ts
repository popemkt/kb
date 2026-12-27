/**
 * The values the bundled families say carry references (`refCarriers`), as
 * code alone: what the page's query engine is built with (`EngineOptions`).
 * An engine reads values and folds no seed, so it loads this list and not
 * the declarations, which bring every family's seed, actions and schemas
 * with them. `carriers.test.ts` holds it to what the declarations say.
 */
import { CANVAS_CARRIER } from "@kb/canvas";
import { DATE_CARRIER } from "@kb/days";
import { QUERY_CARRIER, type ValueRefCarrier } from "@kb/query";
import { FILTER_CARRIER, LAYOUT_CARRIER } from "@kb/views";

export const BUNDLED_CARRIERS: readonly ValueRefCarrier[] = [
  QUERY_CARRIER,
  FILTER_CARRIER,
  LAYOUT_CARRIER,
  CANVAS_CARRIER,
  DATE_CARRIER,
];
