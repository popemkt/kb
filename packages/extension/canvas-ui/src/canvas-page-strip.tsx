/**
 * The page strip: the pages of the board a canvas is on (`canvasPages`),
 * each by its node's text, the one showing marked, and "new page", which
 * adds a canvas under the board. ⌥← and ⌥→ turn the page. On a compact
 * stage it stands in the header's row, its current page naming the canvas,
 * and "new page" is its mark.
 */
import { PlusIcon } from "@phosphor-icons/react";
import { cn, IconButton } from "@kb/ui-sdk";
import { withHint } from "./canvas-keymap";

export interface CanvasPageTab {
  readonly id: string;
  readonly label: string;
}

export function CanvasPageStrip({
  compact,
  pages,
  current,
  onOpen,
  onNew,
}: {
  /** The stage is compact (`compactStage`): the strip stands in the header's row. */
  compact: boolean;
  pages: readonly CanvasPageTab[];
  current: string;
  onOpen: (id: string) => void;
  onNew: () => void;
}) {
  const open = withHint("Open this page", { type: "page", step: -1 }, { type: "page", step: 1 });
  return (
    <nav
      aria-label="Pages"
      className={cn(
        "flex items-center gap-1",
        compact
          ? "min-w-0 flex-1 kb-finger-targets pointer-coarse:gap-3"
          : "h-8 shrink-0 border-b border-foreground/[0.06] px-3",
      )}
    >
      {/* The pages scroll where they do not fit, and "new page" stays in sight after them. */}
      <div className="-m-0.75 flex min-w-0 items-center gap-1 overflow-x-auto p-0.75">
        {pages.map((page) => (
          <button
            key={page.id}
            type="button"
            aria-current={page.id === current ? "page" : undefined}
            title={page.id === current ? undefined : open}
            className={cn(
              "shrink-0 rounded-md px-2 py-0.5 text-label",
              page.id === current
                ? "bg-foreground/[0.07] text-foreground"
                : "text-faint-foreground hover:bg-foreground/5 hover:text-muted-foreground",
            )}
            onClick={() => onOpen(page.id)}
          >
            {page.label}
          </button>
        ))}
      </div>
      {compact ? (
        <IconButton label="New page" icon={PlusIcon} size="md" onClick={onNew} />
      ) : (
        <button
          type="button"
          className="flex shrink-0 items-center gap-1 rounded-md px-2 py-0.5 text-label text-faint-foreground hover:bg-foreground/5 hover:text-muted-foreground"
          onClick={onNew}
        >
          <PlusIcon size={12} aria-hidden />
          New page
        </button>
      )}
    </nav>
  );
}
