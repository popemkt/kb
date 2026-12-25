/**
 * Where a followed date leads (DESIGN.md → Provider roles): the page role
 * `ui.date-target`, whose provider answers the node a date value opens,
 * made if need be, or null when a date leads nowhere. Core owns the role,
 * and its default, {@link leadsNowhere}, answers null; a family that
 * replaces it (days, with the date's day) is elected over it as any
 * replacement is.
 */
import { DATE_TARGET_ROLE } from "@kb/contracts";
import { Role, Service } from "@kb/plugin";
import { callPageRole, defaultElected } from "./plugins.ts";
import { toast, wordsOf } from "./toast.ts";

/** The node `date` (`YYYY-MM-DD`) opens, or null when it leads nowhere. */
export type DateTarget = (date: string) => Promise<string | null>;

export const DateTargetService = Service<DateTarget>()(
  DATE_TARGET_ROLE.role,
  DATE_TARGET_ROLE.spec,
);

const DateTargetRole = Role(DateTargetService);

/** Core's answer, the role's default: a date leads nowhere. */
export const leadsNowhere: DateTarget = () => Promise.resolve(null);

/** How long the elected provider may take before the next candidate answers. */
const DATE_TARGET_BUDGET_MS = 5_000;

/**
 * Whether a date leads anywhere: a provider other than core's, whose dates
 * lead nowhere, is elected. What offers a date as a place to go (the
 * text's `@`) offers none while this is false.
 */
export function datesLead(): boolean {
  return !defaultElected(DateTargetRole);
}

/**
 * The node `date` leads to now, or null: it leads nowhere, or its node could
 * not be had, which the person who followed it is told here.
 */
export async function dateTarget(date: string): Promise<string | null> {
  try {
    return await callPageRole(DateTargetRole, (target) => target(date), DATE_TARGET_BUDGET_MS);
  } catch (cause) {
    toast(`${date} did not open: ${wordsOf(cause)}`);
    return null;
  }
}
