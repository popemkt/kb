import { asInstance } from "@kb/ui-sdk";

/** What holds the selection at an instance of the outline: a row, or a page's title. */
export function drawnAt(instanceKey: string, within: ParentNode = document): HTMLElement | null {
  const at = `[data-instance-key="${CSS.escape(instanceKey)}"]`;
  const drawn = within.querySelector(`[data-node-row='true']${at}, [data-zoom-title='true']${at}`);
  return asInstance(drawn, HTMLElement) ?? null;
}

/** Bring what is drawn at `instanceKey` into view, once the page has drawn it. */
export function bringIntoView(instanceKey: string, how: ScrollIntoViewOptions): void {
  requestAnimationFrame(() => drawnAt(instanceKey)?.scrollIntoView(how));
}
