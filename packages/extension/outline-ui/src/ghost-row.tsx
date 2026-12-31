/**
 * The outline's add row (DESIGN-UI.md → Outline layout, "A ghost row is an
 * add row"): the shared line (`AddRow`), a line of the list it ends, so a
 * screen reader meets it as one of its rows. It is the only add affordance an
 * outline list draws: under a page's rows, under an open row that has no rows
 * yet, and under a query's results.
 */
import type { ComponentProps } from "react";
import { AddRow } from "@kb/ui-sdk";
import { useLayoutSession } from "./row-layout-session";
import { useRowPart } from "./row-rest";

/** `atRest`: the first row's place, on an empty page or in an empty query; any other shows when it is pointed at. */
export function GhostRow({
  depth,
  atRest = false,
  ...rest
}: ComponentProps<typeof AddRow> & { readonly depth: number }) {
  const row = useRowPart(depth);
  if (useLayoutSession((session) => session !== null)) return null;
  return <AddRow {...row} {...rest} depth={depth} atRest={atRest} />;
}
