import { useEffect, useEffectEvent } from "react";
import {
  ArrowCounterClockwiseIcon,
  ArrowsInIcon,
  MagnifyingGlassIcon,
  MinusIcon,
  PlusIcon,
} from "@phosphor-icons/react";
import { cn, STAGE_CHROME } from "@kb/ui-sdk";
import { isGraphShortcutTarget } from "./graph-interaction";
import type { LensPerspective, RendererCapabilities } from "@kb/graph";
import { CAPABILITY_REASONS } from "./graph-capabilities";
import type { GraphCameraControls } from "./graph-camera-controls";
import { GraphSearchField } from "./graph-search-field";
import type { GraphSearch } from "./graph-search";
import { GraphSettings } from "./graph-settings";
import { ToolbarButton } from "./graph-toolbar-button";

interface GraphToolbarProps {
  capabilities: RendererCapabilities;
  controls: GraphCameraControls | null;
  selectedNodeId: string | null;
  search: GraphSearch;
  /** The graph's frame is compact (`compactStage`): an open search replaces the buttons. */
  compact: boolean;
  perspective?: LensPerspective | null;
}

export function GraphToolbar({
  capabilities,
  controls,
  selectedNodeId,
  search,
  compact,
  perspective,
}: GraphToolbarProps) {
  // The camera keys read the latest controls, capabilities and selection.
  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || isGraphShortcutTarget(e.target))
      return;
    const caps = capabilities;
    const cam = controls;

    if (e.key === "/" && caps.search) {
      e.preventDefault();
      search.show();
      return;
    }
    if (!cam) return;

    switch (e.key) {
      case "+":
      case "=":
        if (!caps.zoom) return;
        e.preventDefault();
        cam.zoomIn();
        break;
      case "-":
        if (!caps.zoom) return;
        e.preventDefault();
        cam.zoomOut();
        break;
      case "0":
        if (!caps.reset) return;
        e.preventDefault();
        cam.reset();
        break;
      case "f":
        e.preventDefault();
        if (selectedNodeId !== null && caps.focus) {
          cam.focusNode(selectedNodeId);
        } else if (caps.fit) {
          cam.fit();
        }
        break;
      default:
        // Any other key belongs to the page, not the camera.
        break;
    }
  });
  useEffect(() => {
    const listener = (e: KeyboardEvent) => onKey(e);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  // In a compact frame an open search has the row to itself.
  const alone = compact && search.open;
  return (
    <div
      {...STAGE_CHROME}
      className={cn(
        "flex items-center gap-1 rounded-lg border border-foreground/8 bg-popover p-1 shadow-floating",
        alone && "basis-full",
      )}
      data-testid="graph-toolbar"
    >
      {search.open ? <GraphSearchField search={search} /> : null}
      {alone ? null : (
        <ToolbarButtons
          capabilities={capabilities}
          controls={controls}
          search={search}
          perspective={perspective}
        />
      )}
    </div>
  );
}

/** The toolbar's buttons: search, the camera's verbs, and the graph's options. */
function ToolbarButtons({
  capabilities,
  controls,
  search,
  perspective,
}: Pick<GraphToolbarProps, "capabilities" | "controls" | "search" | "perspective">) {
  /** A camera verb is live only when the renderer allows it and controls exist. */
  const verb = (name: "zoom" | "fit" | "reset", run: (c: GraphCameraControls) => void) => ({
    disabled: !capabilities[name] || controls === null,
    disabledReason: CAPABILITY_REASONS[name],
    onClick: () => {
      if (controls) run(controls);
    },
  });
  return (
    <>
      <ToolbarButton
        icon={<MagnifyingGlassIcon size={14} />}
        label="Search"
        shortcut="/"
        disabled={!capabilities.search}
        disabledReason={CAPABILITY_REASONS.search}
        onClick={search.show}
      />
      <div className="mx-0.5 h-4 w-px bg-foreground/8" />
      <ToolbarButton
        icon={<PlusIcon size={14} />}
        label="Zoom in"
        shortcut="+"
        {...verb("zoom", (c) => c.zoomIn())}
      />
      <ToolbarButton
        icon={<MinusIcon size={14} />}
        label="Zoom out"
        shortcut="-"
        {...verb("zoom", (c) => c.zoomOut())}
      />
      <ToolbarButton
        icon={<ArrowsInIcon size={14} />}
        label="Fit view"
        shortcut="f"
        {...verb("fit", (c) => c.fit())}
      />
      <ToolbarButton
        icon={<ArrowCounterClockwiseIcon size={14} />}
        label="Reset"
        shortcut="0"
        {...verb("reset", (c) => c.reset())}
      />
      {perspective ? (
        <>
          <div className="mx-0.5 h-4 w-px bg-foreground/8" />
          <GraphSettings perspective={perspective} />
        </>
      ) : null}
    </>
  );
}
