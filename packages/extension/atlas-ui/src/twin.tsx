import { cn } from "@kb/ui-sdk";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { BadgeLayer } from "./badge-layer";
import { markAt, type Mark } from "./marks";
import type { AtlasPoint } from "./model";

/** The window the copy is drawn in, before it is scaled to the room there is. */
const TWIN = { width: 1280, height: 800 } as const;

/** The copy's window name, by which an atlas opened inside one knows where it is. */
export const TWIN_WINDOW = "kb-atlas-twin";

/** Send the copy to `path` as a link in it would, without loading it again. */
function send(view: Window, path: string): void {
  view.history.pushState({}, "", path);
  view.dispatchEvent(new PopStateEvent("popstate"));
}

/**
 * The app itself, running small: the same build, store and plugins, so what
 * it shows is what is true now. It is looked at, not worked in, until the
 * reader asks to use it (to open a menu and see what is inside).
 */
export function Twin({
  scene,
  using,
  marks,
  onDocument,
  ...layer
}: {
  /** Where the copy was last sent; a new value each time, so the same page can be asked for again. */
  readonly scene: { readonly path: string };
  readonly using: boolean;
  readonly marks: readonly Mark[];
  readonly onDocument: (doc: Document | null) => void;
  readonly points: ReadonlyMap<string, AtlasPoint>;
  readonly shown: (point: string) => boolean;
  readonly active: string | null;
  readonly onHover: (point: string | null) => void;
  readonly onPick: (point: string) => void;
}) {
  const room = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [first] = useState(scene.path);
  const [scale, setScale] = useState(0.5);
  useLayoutEffect(() => {
    const box = room.current;
    if (box === null) return undefined;
    const fit = () =>
      setScale(Math.min(box.clientWidth / TWIN.width, box.clientHeight / TWIN.height));
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(box);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const view = frame.current?.contentWindow;
    if (view !== null && view !== undefined && view.location.pathname !== scene.path)
      if (view.location.href !== "about:blank") send(view, scene.path);
  }, [scene]);
  const at = (event: { readonly nativeEvent: MouseEvent }) =>
    markAt(marks, event.nativeEvent.offsetX / scale, event.nativeEvent.offsetY / scale);
  return (
    <div ref={room} className="relative min-h-0 flex-1 overflow-hidden">
      <div
        className="absolute left-1/2 top-0 -translate-x-1/2 overflow-hidden rounded-lg border border-foreground/10 bg-background shadow-lifted"
        style={{ width: TWIN.width * scale, height: TWIN.height * scale }}
      >
        {/* oxlint-disable-next-line react/iframe-missing-sandbox -- the page itself, from its own origin: a sandbox that let it run would fence nothing */}
        <iframe
          ref={frame}
          name={TWIN_WINDOW}
          title="A live copy of kb"
          src={first}
          tabIndex={using ? 0 : -1}
          onLoad={(event) => onDocument(event.currentTarget.contentDocument)}
          className="origin-top-left border-0"
          style={{ ...TWIN, transform: `scale(${scale})` }}
        />
        {using ? null : (
          <div
            role="presentation"
            className={cn("absolute inset-0", layer.active !== null && "cursor-pointer")}
            onMouseMove={(event) => layer.onHover(at(event))}
            onMouseLeave={() => layer.onHover(null)}
            onClick={(event) => {
              const point = at(event);
              if (point !== null) layer.onPick(point);
            }}
          />
        )}
        <BadgeLayer marks={marks} scale={scale} {...layer} />
      </div>
    </div>
  );
}
