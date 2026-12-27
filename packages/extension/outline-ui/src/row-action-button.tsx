/**
 * The button of an action a line offers at the end of its words: a
 * reference row's Link, a heading's Open as query.
 */
import type { ButtonHTMLAttributes } from "react";
import { openAsQuery, useOpenNode } from "@kb/ui-sdk";
import type { ListedQuery } from "./listed-query";

export function RowActionButton(props: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      {...props}
      type="button"
      className="rounded-xs border border-border/60 bg-background px-2 py-0.5 text-caption font-medium text-muted-foreground enabled:hover:bg-foreground/[0.08] enabled:hover:text-foreground disabled:kb-idle transition-colors duration-100 enabled:cursor-pointer"
    />
  );
}

/**
 * Open what a heading's list holds as a query node under `parent`, the
 * page's node. `query` is asked for when it is pressed.
 */
export function OpenAsQuery({
  parent,
  query,
}: {
  readonly parent: string;
  readonly query: () => ListedQuery;
}) {
  const open = useOpenNode();
  return (
    <RowActionButton
      data-open-as-query="true"
      title="Save this list as a query under this node, and open it"
      onClick={() => void openAsQuery({ ...query(), parent }, open)}
    >
      Open as query
    </RowActionButton>
  );
}
