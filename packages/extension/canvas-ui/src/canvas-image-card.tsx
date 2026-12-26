import { useState } from "react";
import { pictureBox, type CanvasFileNode } from "@kb/canvas";
import { assetSrcUrl } from "@kb/ui-sdk";
import { BareCard, CardFrame, type CardHold } from "./canvas-card-frame";
import { outlineRadius } from "./canvas-dom-paint";
import type { FaceLayout } from "./canvas-face";

interface ImageCardProps extends Pick<FaceLayout, "box"> {
  card: CanvasFileNode;
  hold: CardHold;
}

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
  const { x, y, width, height, radius } = pictureBox(card, outlineRadius(card));
  return (
    <CardFrame card={card} box={box} hold={hold}>
      <img
        src={src}
        alt=""
        draggable={false}
        className="pointer-events-none absolute object-cover"
        style={{ left: x, top: y, width, height, borderRadius: radius }}
        onError={() => setFailed(src)}
      />
    </CardFrame>
  );
}
