import { DotsThreeIcon } from "@phosphor-icons/react";
import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  cn,
  IconButton,
  MENU_SURFACE,
  Reveal,
  RowTabProvider,
  useAnchoredPosition,
  useDismiss,
} from "@kb/ui-sdk";

export interface DrawnPart {
  readonly id: string;
  readonly label: string;
  readonly content: ReactNode;
  readonly quiet: boolean;
  readonly required: boolean;
}

/** The placeholder reserves the button's first-line width. Only this place
 * wakes on first contact, and Reveal owns later changes in visibility. */
function OnPoint({ children, quiet }: { children: ReactNode; quiet: boolean }) {
  const [seen, setSeen] = useState(!quiet);
  const wait = useCallback((element: HTMLSpanElement | null) => {
    const line = element?.closest("[data-node-row]");
    if (!line) return undefined;
    const arrive = () => setSeen(true);
    if (line.matches(":hover, :focus-within")) {
      arrive();
      return undefined;
    }
    const events = ["pointerover", "pointerdown", "focusin"];
    for (const name of events) line.addEventListener(name, arrive);
    return () => {
      for (const name of events) line.removeEventListener(name, arrive);
    };
  }, []);
  if (!seen && quiet)
    return (
      <span ref={wait} aria-hidden className="inline-block size-6 shrink-0 pointer-coarse:w-11" />
    );
  return (
    <Reveal by={quiet ? "node" : null} touch="focus">
      {children}
    </Reveal>
  );
}

function More({ parts }: { parts: readonly DrawnPart[] }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const position = useAnchoredPosition(button, panel, open);
  useDismiss(open, { inside: [panel], trigger: button }, () => setOpen(false));
  useLayoutEffect(() => {
    if (open) (panel.current?.querySelector("button") ?? panel.current)?.focus();
  }, [open]);
  const label = `${parts.length} more`;
  return (
    <>
      <IconButton
        ref={button}
        icon={DotsThreeIcon}
        label={label}
        size="md"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen(!open)}
      />
      {open &&
        createPortal(
          <div
            role="dialog"
            aria-label={label}
            tabIndex={-1}
            ref={panel}
            className={cn(MENU_SURFACE, "flex flex-col gap-1")}
            style={position}
            onClick={(event) => {
              event.stopPropagation();
              if (event.target instanceof window.Element && event.target.closest("button")) {
                setOpen(false);
                button.current?.focus();
              }
            }}
          >
            <RowTabProvider value>
              {parts.map(({ id, label: name, content }) => (
                <label className="flex cursor-pointer items-center gap-2 px-1" key={id}>
                  {content}
                  <span>{name}</span>
                </label>
              ))}
            </RowTabProvider>
          </div>,
          document.body,
        )}
    </>
  );
}

/** The padlock keeps the first place. Two parts stay beside the words,
 * and the others keep their own controls inside the popover. */
export function RowPlace({ parts, limited }: { parts: readonly DrawnPart[]; limited: boolean }) {
  const ordered =
    limited && parts.length > 2
      ? parts.toSorted(
          (a, b) => Number(b.required) - Number(a.required) || Number(a.quiet) - Number(b.quiet),
        )
      : parts;
  const visible = limited ? ordered.slice(0, 2) : ordered;
  const rest = ordered.slice(visible.length);
  const more = rest.length > 0 ? <More parts={rest} /> : null;
  return (
    <span
      className="kb-view-control inline-flex shrink-0 items-center gap-1 select-none"
      onClick={(event) => event.stopPropagation()}
    >
      {visible.map(({ id, content, quiet }) => (
        <OnPoint key={id} quiet={quiet}>
          {content}
        </OnPoint>
      ))}
      {more && <OnPoint quiet={rest.every((part) => part.quiet)}>{more}</OnPoint>}
    </span>
  );
}
