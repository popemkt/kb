import { atlasPath } from "@kb/atlas";
import { IconButton, navigate } from "@kb/ui-sdk";
import { ArrowsOutIcon, XIcon } from "@phosphor-icons/react";
import { useState } from "react";
import { createPortal } from "react-dom";
import { BadgeLayer } from "./badge-layer";
import { useNumbered } from "./marks";
import { mapGroups } from "./model";
import { PointList } from "./point-list";
import { useAtlas } from "./use-atlas";
import { useHovered } from "./use-hovered";

const everything = () => true;

/** The atlas laid over the page you are on: its marks, numbered in place, and their cards. */
export default function AtlasDock({ onClose }: { readonly onClose: () => void }) {
  const reading = useAtlas();
  const { drawing, marked, numbers } = useNumbered(document);
  const [hovered, setHovered] = useHovered();
  const [open, setOpen] = useState<string | null>(null);
  const active = hovered ?? (open === null ? null : { point: open });
  return (
    <>
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-foreground/[0.06] px-3">
        <h2 className="flex-1 text-meta font-medium text-foreground/80">Atlas</h2>
        <IconButton
          label="Open the atlas"
          icon={ArrowsOutIcon}
          onClick={() => navigate(atlasPath(open === null ? {} : { at: open }))}
        />
        <IconButton label="Close" icon={XIcon} onClick={onClose} />
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <PointList
          groups={mapGroups("page", reading.points, marked).slice(0, 1)}
          numbers={numbers}
          reading={reading}
          by={null}
          active={active}
          open={open}
          onHover={setHovered}
          onOpen={setOpen}
        />
      </div>
      {createPortal(
        <div className="pointer-events-none fixed inset-0 z-50">
          <BadgeLayer
            drawing={drawing}
            scale={1}
            reading={reading}
            shown={everything}
            by={null}
            active={active}
            pointed={hovered !== null}
            onHover={setHovered}
            onPick={setOpen}
          />
        </div>,
        document.body,
      )}
    </>
  );
}
