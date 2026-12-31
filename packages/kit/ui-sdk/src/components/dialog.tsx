/**
 * The one modal (DESIGN-UI.md → Cross-surface polish, "A modal is one
 * component"): a panel over the scrim, dismissed as every popover is
 * (Escape, or a press outside it), with its title and a close button, and
 * Tab kept inside it. Its header and its actions stay in view and only its
 * body scrolls, so the action it is for is never below the fold. On a phone
 * it is a sheet from the bottom of what the person sees, above the keyboard
 * on the screen. It is not the native `<dialog>`: that one's top layer would
 * leave the pickers and popovers a modal opens, which render outside it,
 * inert behind it.
 */
import {
  useInsertionEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";
import { XIcon } from "@phosphor-icons/react";
import { cn } from "../lib/cn";
import { asInstance } from "../lib/dom";
import { keepTabIn } from "../lib/keep-tab-in";
import { useNarrowViewport, useVisibleFrame } from "../lib/viewport";
import { IconButton } from "./icon-button";
import { MENU_SURFACE } from "./menu";
import { useAnchoredPosition } from "./use-anchored-position";
import { useDismiss } from "./use-dismiss";

/**
 * The keyboard given back, as the panel goes, to what had it as the panel
 * opened, whichever way it is closed: where the panel still has it, so an
 * answer that has moved the focus on keeps it there.
 */
function useFocusBack(panel: RefObject<HTMLElement | null>): void {
  const opener = useRef<Element | null>(null);
  // Before anything it renders takes the focus, as `useDismiss` reads it.
  useInsertionEffect(() => {
    opener.current = document.activeElement;
  }, []);
  useLayoutEffect(() => {
    const held = panel.current;
    return () => {
      if (held?.contains(document.activeElement) !== true) return;
      if (opener.current?.isConnected === true)
        asInstance(opener.current, HTMLElement)?.focus({ preventScroll: true });
    };
  }, [panel]);
}

export function Dialog({
  title,
  onClose,
  children,
  actions,
  anchor,
  testId,
  className,
}: {
  /** Small details float by their button on wide screens and use the same sheet on a phone. */
  readonly anchor?: HTMLElement | undefined;
  readonly title: string;
  readonly onClose: () => void;
  /** The body, which scrolls when the panel cannot hold it. */
  readonly children: ReactNode;
  /** The dialog's buttons, in a footer that stays in view below the body. */
  readonly actions?: ReactNode;
  readonly testId?: string;
  /** The panel's own classes, its width above all (`sm:max-w-md` by default). */
  readonly className?: string;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const frame = useVisibleFrame();
  const trigger = useMemo(() => ({ current: anchor ?? null }), [anchor]);
  useLayoutEffect(() => {
    if (!anchor) return undefined;
    anchor.setAttribute("aria-expanded", "true");
    return () => anchor.removeAttribute("aria-expanded");
  }, [anchor]);
  const floats = !useNarrowViewport() && anchor !== undefined;
  const position = useAnchoredPosition(trigger, panel, floats);
  useDismiss(true, { inside: [panel], trigger }, onClose);
  useFocusBack(panel);
  return (
    <div
      className={floats ? "contents" : "fixed z-50 flex items-end justify-center sm:items-center"}
      style={floats ? undefined : frame}
    >
      {!floats && <div aria-hidden className="fixed inset-0 bg-scrim/40" />}
      <div
        ref={panel}
        role="dialog"
        aria-modal={floats ? undefined : true}
        style={position}
        aria-label={title}
        data-testid={testId}
        onKeyDown={keepTabIn}
        className={cn(
          "flex flex-col overflow-hidden",
          floats
            ? [MENU_SURFACE, "w-80 p-0"]
            : "relative max-h-[90%] w-full rounded-t-xl border border-border bg-popover text-popover-foreground shadow-modal sm:max-w-md sm:rounded-xl",
          className,
        )}
      >
        <div className="flex shrink-0 items-center gap-2 px-4 pt-4 pb-3">
          <h2 className="min-w-0 flex-1 text-heading text-foreground">{title}</h2>
          <IconButton
            autoFocus={anchor !== undefined}
            label="Close"
            icon={XIcon}
            size="md"
            onClick={onClose}
          />
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pb-4">
          {children}
        </div>
        {actions === undefined ? null : (
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border px-4 py-3">
            {actions}
          </div>
        )}
      </div>
    </div>
  );
}
