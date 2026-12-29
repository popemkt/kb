import type { RefState } from "@kb/model";
import type { MouseEvent, ReactNode } from "react";
import { cn } from "../lib/cn";
import { DROP_LIT, dropPlaceProps } from "../lib/drop-place";
import { hasText } from "../lib/text";
import { RefName } from "./ref-name";

/** What a section lists: the node a row opens, and the label it shows. */
export interface SidebarNavItem {
  id: string;
  label: string;
}

/**
 * One sidebar entry. A primitive, so every plugin's section draws the same
 * row. Its click is handed to its owner, which may read the modifier keys
 * (⌘-click opens elsewhere).
 */
export function SidebarRow({
  label,
  state = "live",
  icon,
  active,
  indented,
  onClick,
  muted,
  dropNode,
}: {
  label: string;
  /** Whether the node the row names is there (`RefName`); a row that names none is live. */
  state?: RefState;
  icon?: ReactNode;
  active?: boolean;
  indented?: boolean;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  muted?: boolean;
  /** The node rows dragged onto it go under; none, and it takes no drop. */
  dropNode?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={state === "live" ? label : undefined}
      aria-current={active === true ? true : undefined}
      {...dropPlaceProps(dropNode)}
      className={cn(
        "flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-meta transition-colors duration-100",
        indented === true && "pl-7",
        dropNode !== undefined && DROP_LIT,
        active === true
          ? // GAP [[01M5SNSR9AC5V1NA31QY8DNEX6]] a theme cannot invert the selected row
            "bg-foreground/[0.08] text-foreground"
          : muted === true
            ? "text-faint-foreground hover:bg-foreground/[0.03] hover:text-muted-foreground"
            : "text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground",
      )}
    >
      {icon !== undefined && icon !== null ? (
        <span className="flex h-4 w-4 shrink-0 items-center justify-center">{icon}</span>
      ) : null}
      <RefName className="min-w-0 truncate" name={label} state={state} />
    </button>
  );
}

/** A titled list of sidebar rows, named by its title for assistive technology. */
export function SidebarSection({ title, children }: { title?: string; children: ReactNode }) {
  const named = hasText(title);
  return (
    <div className="mb-3" {...(named ? { role: "group", "aria-label": title } : {})}>
      {named ? (
        <div
          aria-hidden
          className="mb-1 px-2 text-caption font-medium kb-label text-faint-foreground"
        >
          {title}
        </div>
      ) : null}
      <div className="flex flex-col gap-0.5">{children}</div>
    </div>
  );
}
