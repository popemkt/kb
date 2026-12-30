import { DotsThreeIcon } from "@phosphor-icons/react";
import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useSeen } from "./use-seen";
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
  readonly component?: boolean;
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
      className="max-w-full"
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

interface PlaceProps {
  parts: readonly DrawnPart[];
  limited: boolean;
  place: Place;
  header?: boolean;
}

/** A hidden subtree or an empty grouping element contributes no content.
 * Count real controls, images and canvases even when they have no text. */
function draws(node: Node): boolean {
  if (node.nodeType === Node.TEXT_NODE) return Boolean(node.textContent?.trim());
  if (!(node instanceof window.Element) || node.hasAttribute("hidden")) return false;
  return !node.matches("span, div") || Array.from(node.childNodes).some(draws);
}

/** A React component can return nothing, suspend or fail. Mount it once
 * on screen. Its drawing moves between the row and More without a second
 * render to guess whether it has any content. */
function Drawing({
  part,
  report,
}: {
  part: DrawnPart;
  report: (id: string, box: HTMLElement | null) => void;
}) {
  const [box] = useState(() => document.createElement("span"));
  useLayoutEffect(() => {
    const check = () => report(part.id, draws(box) ? box : null);
    const observer = new MutationObserver(check);
    observer.observe(box, {
      childList: true,
      subtree: true,
      characterData: true,
      attributeFilter: ["hidden"],
    });
    check();
    return () => {
      observer.disconnect();
      report(part.id, null);
    };
  }, [box, part.id, report]);
  return createPortal(part.content, box);
}

/** Only limited places with custom components need to wait for their drawings. */
export function CountingPlace({ parts, ...place }: PlaceProps) {
  const [ref, seen] = useSeen("0px");
  const [boxes, setBoxes] = useState<ReadonlyMap<string, HTMLElement>>(new Map());
  const report = useCallback((id: string, box: HTMLElement | null) => {
    setBoxes((previous) => {
      if ((previous.get(id) ?? null) === box) return previous;
      const next = new Map(previous);
      if (box) next.set(id, box);
      else next.delete(id);
      return next;
    });
  }, []);
  const available = parts.flatMap((part) => {
    if (part.component !== true) return [part];
    const box = boxes.get(part.id);
    if (!box) return [];
    const content = (
      <span
        className="contents"
        ref={(slot) => {
          if (slot && slot !== box.parentElement) slot.append(box);
        }}
      />
    );
    return [{ ...part, content }];
  });
  return (
    <>
      {seen ? (
        parts.map(
          (part) =>
            part.component === true && <Drawing key={part.id} part={part} report={report} />,
        )
      ) : (
        <span aria-hidden ref={ref} className="inline-block align-top" />
      )}
      {available.length > 0 && <RowPlace {...place} parts={available} />}
    </>
  );
}

/** The padlock keeps the first place. Two parts stay beside the words,
 * and the others keep their own controls inside the popover. */
export function RowPlace({ parts, limited, place, header = false }: PlaceProps) {
  const end = place === "end";
  const ordered = limited
    ? parts.toSorted(
        (a, b) => Number(b.required) - Number(a.required) || Number(a.quiet) - Number(b.quiet),
      )
    : parts;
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
          ? "flex w-full items-start"
          : "inline-flex items-center",
        end ? "h-(--kb-text-line)" : "max-w-full flex-wrap",
        // A quiet block needs no spare line. Keep its controls reachable as soon as the row takes focus.
        place === "below" &&
          !header &&
          parts.every((part) => part.quiet) &&
          "h-0 overflow-clip group-hover/node:h-auto group-focus-within/node:h-auto has-[[aria-expanded=true]]:h-auto",
        beside && "absolute top-0 left-full ml-1",
      )}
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
