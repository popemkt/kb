import { LinkSimpleIcon } from "@phosphor-icons/react";
import { linkCard, type CanvasLinkNode } from "@kb/canvas";
import { CardFrame, type CardHold } from "./canvas-card-frame";
import type { FaceLayout } from "./canvas-face";

interface LinkCardProps extends Pick<FaceLayout, "box"> {
  card: CanvasLinkNode;
  hold: CardHold;
}

/**
 * A link item: a card for its web page, its title over its host, both read
 * from the address (`linkCard`); kb never fetches the page. Following it
 * leads to the page (`itemLead`). It has no editor.
 */
export function LinkCard({ card, box, hold }: LinkCardProps) {
  const { title, host } = linkCard(card.url);
  return (
    <CardFrame card={card} box={box} hold={hold} className="p-3">
      <div data-card-words className="relative flex min-w-0 flex-col gap-0.5">
        <span className="truncate text-ui font-medium text-foreground">{title}</span>
        {host !== "" && (
          <span className="flex min-w-0 items-center gap-1 text-label text-faint-foreground">
            <LinkSimpleIcon size={12} className="shrink-0" aria-hidden />
            <span className="truncate">{host}</span>
          </span>
        )}
      </div>
    </CardFrame>
  );
}
