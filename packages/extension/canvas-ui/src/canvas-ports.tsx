import type { CanvasSide } from "@kb/canvas";
import { cn, Reveal } from "@kb/ui-sdk";
import { PORT_SIZE } from "./canvas-chrome";

/** Shared, unclipped connection targets for every canvas card. */
export function CanvasPorts({
  onPortDown,
}: {
  onPortDown: (side: CanvasSide, event: React.PointerEvent) => void;
}) {
  return (["left", "right", "top", "bottom"] as const).map((side) => (
    <Reveal
      key={side}
      by="card"
      touch="focus"
      className={cn(
        "absolute z-20",
        side === "left" && "top-1/2 left-0 -translate-x-1/2 -translate-y-1/2",
        side === "right" && "top-1/2 right-0 translate-x-1/2 -translate-y-1/2",
        side === "top" && "top-0 left-1/2 -translate-x-1/2 -translate-y-1/2",
        side === "bottom" && "bottom-0 left-1/2 -translate-x-1/2 translate-y-1/2",
      )}
      style={{ width: PORT_SIZE, height: PORT_SIZE }}
    >
      <button
        type="button"
        data-port={side}
        aria-label={`Connect ${side}`}
        className="flex size-full items-center justify-center rounded-full text-foreground/35 transition-colors hover:text-primary focus-visible:outline-2 focus-visible:outline-primary"
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          event.stopPropagation();
          onPortDown(side, event);
        }}
      >
        <span className="h-2.5 w-2.5 rounded-full border-2 border-current bg-background shadow-raised" />
      </button>
    </Reveal>
  ));
}
