import { cn } from "@kb/ui-sdk";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { BadgeLayer, type Looking } from "./badge-layer";
import { placeAt, type Drawing } from "./marks";

/** The window the copy is drawn in: a desktop's, or a phone's where that is all the room there is. */
const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };
const PHONE_ROOM = 560;

/** The copy's window name, by which an atlas opened inside one knows where it is. */
export const TWIN_WINDOW = "kb-atlas-twin";

/** The copy's window and its scale, so that it is as wide as the room. */
interface Fit {
  readonly width: number;
  readonly height: number;
  readonly scale: number;
}

/** As wide as the room and shaped as a window is, or as much of one as the room has the height for. */
function fitTo(room: { readonly width: number; readonly height: number }): Fit {
  const { width, height } = room.width < PHONE_ROOM ? PHONE : DESKTOP;
  const scale = room.width / width;
  return { width, height: Math.min(height, Math.round(room.height / scale)), scale };
}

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
  drawing,
  onDocument,
  ...looking
}: Looking & {
  /** Where the copy was last sent; a new value each time, so the same page can be asked for again. */
  readonly scene: { readonly path: string };
  readonly using: boolean;
  readonly drawing: Drawing;
  readonly onDocument: (doc: Document | null) => void;
}) {
  const room = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [first] = useState(scene.path);
  const [fit, setFit] = useState<Fit>({ ...DESKTOP, scale: 0.5 });
  useLayoutEffect(() => {
    const box = room.current;
    if (box === null) return undefined;
    const measure = () => {
      const { clientWidth: width, clientHeight } = box;
      const height = clientHeight - parseFloat(getComputedStyle(box).paddingBottom);
      if (width > 0 && height > 0) setFit(fitTo({ width, height }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const view = frame.current?.contentWindow;
    if (view !== null && view !== undefined && view.location.pathname !== scene.path)
      if (view.location.href !== "about:blank") send(view, scene.path);
  }, [scene]);
  const { width, height, scale } = fit;
  const at = (event: { readonly nativeEvent: MouseEvent }) =>
    placeAt(drawing, event.nativeEvent.offsetX / scale, event.nativeEvent.offsetY / scale);
  return (
    <div ref={room} className="min-h-0 flex-1 pb-3">
      <div
        className={cn(
          "relative overflow-hidden rounded-lg bg-background shadow-lifted ring-1",
          using ? "ring-primary" : "ring-foreground/10",
        )}
        style={{ height: height * scale }}
      >
        {/* oxlint-disable-next-line react/iframe-missing-sandbox -- the page itself, from its own origin: a sandbox that let it run would fence nothing */}
        <iframe
          ref={frame}
          name={TWIN_WINDOW}
          title="A live copy of kb"
          src={first}
          tabIndex={using ? 0 : -1}
          onLoad={(event) => onDocument(event.currentTarget.contentDocument)}
          className="absolute left-0 top-0 origin-top-left border-0"
          style={{ width, height, transform: `scale(${scale})` }}
        />
        {using ? null : (
          <div
            role="presentation"
            className={cn("absolute inset-0", looking.active !== null && "cursor-pointer")}
            onMouseMove={(event) => looking.onHover(at(event))}
            onMouseLeave={() => looking.onHover(null)}
            onClick={(event) => {
              const place = at(event);
              if (place !== null) looking.onPick(place.point);
            }}
          />
        )}
        <BadgeLayer drawing={drawing} scale={scale} {...looking} />
      </div>
    </div>
  );
}
