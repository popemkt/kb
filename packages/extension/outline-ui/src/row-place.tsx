import { DotsThreeIcon } from "@phosphor-icons/react";
import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Place } from "./row-layout";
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
  readonly mark?: Readonly<Record<string, string>>;
  readonly label: string;
  readonly content: ReactNode;
  readonly quiet: boolean;
  readonly required: boolean;
}

/** The placeholder reserves the button's first-line width. Only this place
 * wakes on first contact, and Reveal owns later changes in visibility. */
function OnPoint({
  children,
  quiet,
  mark,
  eager = false,
  header = false,
}: {
  children: ReactNode;
  mark?: Readonly<Record<string, string>> | undefined;
  quiet: boolean;
  eager?: boolean;
  header?: boolean;
}) {
  const [seen, setSeen] = useState(header || eager || !quiet);
  const wait = useCallback((element: HTMLSpanElement | null) => {
    const line = element?.closest("[data-node-row], [data-row-line]");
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
    <Reveal
      {...mark}
      by={quiet ? (header ? "header" : "node") : null}
      touch={header ? "rest" : "focus"}
    >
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
              {parts.map(({ id, label: name, content, mark }) => (
                <label {...mark} className="flex cursor-pointer items-center gap-2 px-1" key={id}>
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

function useShownParts(parts: readonly DrawnPart[], place: Place, header: boolean) {
  // Below sits outside the line's hover group. Follow only the enclosing
  // row here: a child row has its own group, even inside this block.
  const [pointed, point] = useState(false);
  const follow = useCallback((element: HTMLSpanElement | null) => {
    const block = element?.closest("[data-node-block]");
    if (!block) return undefined;
    const track = () =>
      point(
        block.matches(":hover, :focus-within") &&
          !block.querySelector("[data-node-block]:is(:hover, :focus-within)"),
      );
    const events = ["pointerover", "pointerleave", "focusin", "focusout"];
    track();
    for (const name of events) block.addEventListener(name, track);
    return () => {
      for (const name of events) block.removeEventListener(name, track);
    };
  }, []);
  const below = place === "below" && !header;
  if (!below || !parts.some((part) => part.quiet)) return { shown: parts };
  const shown = pointed
    ? parts.map((part) => ({ ...part, quiet: false }))
    : parts.filter((part) => !part.quiet);
  return { shown, follow };
}

/** The padlock keeps the first place. Two parts stay beside the words,
 * and the others keep their own controls inside the popover. */
export function RowPlace({
  parts,
  limited,
  place,
  header = false,
}: {
  parts: readonly DrawnPart[];
  limited: boolean;
  place: Place;
  header?: boolean;
}) {
  const end = place === "end";
  const { shown, follow } = useShownParts(parts, place, header);
  const ordered = limited
    ? shown.toSorted(
        (a, b) => Number(b.required) - Number(a.required) || Number(a.quiet) - Number(b.quiet),
      )
    : shown;
  // A quiet padlock has room in the margin. Keeping it out of the
  // float leaves the tags on the same edge, even while the lock shows.
  const beside =
    !header && end && parts.length === 1 && parts[0]?.required === true && parts[0].quiet;
  const visible = limited ? ordered.slice(0, 2) : ordered;
  const rest = ordered.slice(visible.length);
  const more = rest.length > 0 ? <More parts={rest} /> : null;
  return (
    <span
      className={cn(
        "shrink-0 gap-1 select-none",
        place === "below" || place === "under"
          ? "flex w-full flex-wrap items-start [&>span]:max-w-full"
          : "inline-flex items-center",
        end && "h-(--kb-text-line)",
        beside && "absolute top-0 left-full ml-1",
      )}
      ref={follow}
      onClick={(event) => event.stopPropagation()}
    >
      {visible.map(({ id, content, quiet, required, mark }) => (
        <OnPoint mark={mark} key={id} quiet={quiet} header={header} eager={required}>
          {content}
        </OnPoint>
      ))}
      {more && (
        <OnPoint header={header} quiet={rest.every((part) => part.quiet)}>
          {more}
        </OnPoint>
      )}
    </span>
  );
}
