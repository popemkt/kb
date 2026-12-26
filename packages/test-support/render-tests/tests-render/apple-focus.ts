import type { BrowserContext } from "playwright/test";

/**
 * Give presses the focus Safari gives them. WebKit built for a Mac or an
 * iPhone focuses no button, link, checkbox, radio, slider or menu that is
 * pressed, unless it names its own `tabindex`: the focus goes to the nearest
 * box around it that takes one, or to nothing. WebKit built for Linux, like
 * every other browser here, focuses the control. This is that one rule
 * (`isMouseFocusable`, `PLATFORM(COCOA)` in WebKit's source), laid over the
 * press in place of its default action, so such a control starts no native
 * drag here, which Safari lets it.
 */
export async function focusAsSafariDoes(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    const NOT_BY_PRESS =
      'a[href], button, select, input:is([type="button"], [type="submit"], [type="reset"], [type="checkbox"], [type="radio"], [type="range"], [type="color"], [type="file"], [type="image"])';
    const passes = (el: Element) => el.matches(NOT_BY_PRESS) && !el.hasAttribute("tabindex");
    // oxlint-disable-next-line unicorn/consistent-function-scoping -- an init script's functions go to the page with it
    const focusable = (el: Element): el is HTMLElement =>
      el instanceof HTMLElement &&
      !el.matches(":disabled") &&
      (el.hasAttribute("tabindex") ||
        el.isContentEditable ||
        el.matches("input, textarea, summary, audio[controls], video[controls], iframe"));
    // oxlint-disable-next-line unicorn/consistent-function-scoping -- an init script's functions go to the page with it
    const parentOf = (el: Element): Element | null =>
      el.assignedSlot ??
      el.parentElement ??
      (el.getRootNode() instanceof ShadowRoot ? (el.getRootNode() as ShadowRoot).host : null);

    window.addEventListener(
      "mousedown",
      (e) => {
        if (!e.isTrusted) return;
        const settle = () => {
          window.removeEventListener("mousedown", settle);
          if (done || e.defaultPrevented) return;
          done = true;
          let at =
            e.composedPath().find((step): step is Element => step instanceof Element) ?? null;
          let passed = false;
          while (at !== null) {
            if (passes(at)) passed ||= !at.matches(":disabled");
            else if (focusable(at)) break;
            at = parentOf(at);
          }
          if (!passed) return;
          e.preventDefault();
          if (at instanceof HTMLElement) at.focus({ preventScroll: true });
          else (document.activeElement as HTMLElement | null)?.blur();
        };
        let done = false;
        // Last of the press's listeners, whatever stops it on the way: a
        // microtask runs as the listener that stopped it returns.
        window.addEventListener("mousedown", settle);
        const stop = e.stopPropagation.bind(e);
        e.stopPropagation = () => {
          stop();
          queueMicrotask(settle);
        };
      },
      true,
    );
  });
}
