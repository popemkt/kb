/** Code only, so checking a write on the page does not load the seed. */
import { coreGraph, graphRulesOf } from "@kb/operations";

export const BUNDLED_RULES = graphRulesOf([coreGraph]);
