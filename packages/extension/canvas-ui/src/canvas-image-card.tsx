import { useState } from "react";
import { PICTURE_INSET, type CanvasFileNode } from "@kb/canvas";
import { assetSrcUrl } from "@kb/ui-sdk";
import { BareCard, CardFrame, type CardHold } from "./canvas-card-frame";
import type { FaceLayout } from "./canvas-face";

interface ImageCardProps extends Pick<FaceLayout, "box"> {
  card: CanvasFileNode;
  hold: CardHold;
}

/** The picture inside the card's outline, rounded with it: `rounded-xl`, as `ItemOutline` rounds a card. */
const PICTURE_BOX = {
  inset: PICTURE_INSET,
  width: `calc(100% - ${2 * PICTURE_INSET}px)`,
  height: `calc(100% - ${2 * PICTURE_INSET}px)`,
  borderRadius: `calc(var(--radius-xl) - ${PICTURE_INSET}px)`,
} as const;

/**
 * An image item: its picture filling its card, served from the asset route
 * as markdown media is (`assetSrcUrl`). It has no editor. An asset that is
 * gone — the assets folder is backup-owned and never committed — is said to
 * be missing rather than shown as a broken picture.
 */
export function ImageCard({ card, box, hold }: ImageCardProps) {
  const src = assetSrcUrl(card.file);
  const [failed, setFailed] = useState<string | null>(null);
  if (failed === src) return <BareCard card={card} box={box} hold={hold} />;
  return (
    <CardFrame card={card} box={box} hold={hold}>
      <img
        src={src}
        alt=""
        draggable={false}
        className="pointer-events-none absolute object-cover"
        style={PICTURE_BOX}
        onError={() => setFailed(src)}
      />
    </CardFrame>
  );
}
