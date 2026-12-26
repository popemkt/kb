import { useEffectEvent, useLayoutEffect, useRef } from "react";
import { asInstance, focusIsFree, takeFocus } from "@kb/ui-sdk";

/** What a body loses as it leaves the screen: its scroll offset, and the element of it that had the keyboard. */
interface Kept {
  readonly top: number;
  readonly keyboard: HTMLElement | undefined;
}

const kept = new WeakMap<HTMLElement, Kept>();

const regionOf = (body: HTMLElement): HTMLElement | null =>
  body.querySelector<HTMLElement>("[data-main-region]");

/** Where the keyboard is in `body`, if it is there. */
function keyboardIn(body: HTMLElement): HTMLElement | undefined {
  const at = asInstance(body.ownerDocument.activeElement, HTMLElement);
  return at !== undefined && body.contains(at) ? at : undefined;
}

/**
 * Where a pane's body sits on screen (`usePaneBodies`): it places the body's
 * element, and takes it back. What the move would cost the pane is put back
 * after it: its scroll offset, and the keyboard if this is still the pane it
 * is in and nothing took it since.
 */
export function PaneMount({
  element,
  focused,
}: {
  readonly element: HTMLElement;
  /** This pane is the one the keyboard is in. */
  readonly focused: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const place = useEffectEvent((box: HTMLElement) => {
    box.append(element);
    const { top, keyboard } = kept.get(element) ?? { top: undefined, keyboard: undefined };
    const region = regionOf(element);
    if (region !== null && top !== undefined) region.scrollTop = top;
    if (focused && keyboard !== undefined && focusIsFree(element.ownerDocument.activeElement))
      takeFocus(keyboard);
  });
  useLayoutEffect(() => {
    const box = host.current;
    if (box === null) return undefined;
    place(box);
    return () => {
      kept.set(element, { top: regionOf(element)?.scrollTop ?? 0, keyboard: keyboardIn(element) });
      if (element.parentNode === box) element.remove();
    };
  }, [element]);
  return <div ref={host} className="flex h-full min-h-0 min-w-0 flex-1 flex-col" />;
}
