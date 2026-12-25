/**
 * What a host adds to the language its queries are written in. The functions
 * it lends are run by what a run is given (`Host`); here are only their
 * names, which is all that reading and writing a query needs.
 */
import { PREDICATES } from "./ir.ts";

/** The attributes a host lists an entity's members by: who they are, and the place of each in the list. */
export interface Listing {
  readonly member: string;
  readonly place: string;
}

export interface Dialect {
  /** The host's own functions a stored query may call, beside {@link PREDICATES}. */
  readonly functions: readonly string[];
  /** The two attributes a query reads together to ask for an entity's members in their order (`ChildrenClause`). */
  readonly listing: Listing;
}

const PREDICATE_NAMES: ReadonlySet<string> = new Set(PREDICATES);

/** Whether a stored query may call `name`: a call to anything else keeps it raw. */
export function mayCall(name: string, { functions }: Dialect): boolean {
  return PREDICATE_NAMES.has(name) || functions.includes(name);
}
