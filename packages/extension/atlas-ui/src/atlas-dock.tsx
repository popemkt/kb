import { ATLAS_PATH } from "@kb/atlas";
import { Button, IconButton, navigate } from "@kb/ui-sdk";
import { XIcon } from "@phosphor-icons/react";
import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { BadgeLayer } from "./badge-layer";
import { useMarks } from "./marks";
import { PointList } from "./point-list";
import { useAtlas } from "./use-atlas";

const everything = () => true;

/** The atlas laid over the page you are on: its marks, numbered in place, and their cards. */
export default function AtlasDock({ onClose }: { readonly onClose: () => void }) {
  const reading = useAtlas();
  const marks = useMarks(document);
  const [hovered, setHovered] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const points = useMemo(
    () => new Map(reading.points.map((point) => [point.name, point])),
    [reading.points],
  );
  const numbers = useMemo(
    () => new Map(marks.map(({ point }, index) => [point, index + 1])),
    [marks],
  );
  const active = hovered ?? open;
  return (
    <>
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-foreground/[0.06] px-3">
        <h2 className="flex-1 text-meta font-medium text-foreground/80">
          What can be added to this page
        </h2>
        <Button variant="ghost" onClick={() => navigate(ATLAS_PATH)}>
          Open the atlas
        </Button>
        <IconButton label="Close" icon={XIcon} onClick={onClose} />
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <PointList
          groups={[
            {
              title: "On this screen",
              points: marks.flatMap(({ point }) => points.get(point) ?? []),
            },
          ]}
          numbers={numbers}
          plugins={reading.plugins}
          shown={everything}
          active={active}
          open={open}
          onHover={setHovered}
          onOpen={setOpen}
        />
      </div>
      {createPortal(
        <div className="pointer-events-none fixed inset-0 z-50">
          <BadgeLayer
            marks={marks}
            scale={1}
            points={points}
            shown={everything}
            active={active}
            onHover={setHovered}
            onPick={setOpen}
          />
        </div>,
        document.body,
      )}
    </>
  );
}
