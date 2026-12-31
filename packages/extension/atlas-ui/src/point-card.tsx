import {
  ArrowRightIcon,
  CodeIcon,
  CopyIcon,
  LockSimpleIcon,
  PlusIcon,
} from "@phosphor-icons/react";
import { kernelHosts } from "@kb/plugin";
import { Button, copyText, IconButton, isCompositionKey, navigate } from "@kb/ui-sdk";
import { useEffect, useState } from "react";
import type { Place } from "./marks";
import { agentBrief, fillsByPlugin, reachCode, reachOf, type AtlasPoint, type Fill } from "./model";
import type { AtlasReading } from "./use-atlas";

/** Where a point's readers run, as a person says it. */
const HOST_WORDS = {
  registry: "every surface",
  server: "the server",
  page: "the page",
} as const;

/** How many contributions a card names per plugin until the reader asks for the rest. */
const NAMED = 5;

/** What a card can do on the map it is beside. */
export interface CardActions {
  /** Point at one contribution on the map, or at nothing. */
  readonly onHover: (place: Place | null) => void;
  /** Show only what one plugin adds; absent where the map shows everyone's. */
  readonly onPlugin?: (plugin: string) => void;
  /** Send the map to where the point is drawn; absent where the map is the page itself. */
  readonly onShow?: (seen: { readonly on: string; readonly how?: string }) => void;
}

/** What one plugin added, each thing by its name; pointing at one points at it on the map. */
function Added({
  point,
  plugin,
  fills,
  reading,
  onHover,
  onPlugin,
}: {
  readonly point: string;
  readonly plugin: string;
  readonly fills: readonly Fill[];
  readonly reading: AtlasReading;
} & Pick<CardActions, "onHover" | "onPlugin">) {
  const [all, setAll] = useState(false);
  const label = reading.labelOf(plugin);
  // One thing with no name of its own, or its plugin's, is said by the plugin's.
  const [first, ...others] = fills;
  const only =
    others.length === 0 &&
    (first === undefined || first.name === null || reading.nameOf(first) === label);
  // Two keys of one command have one name, and it is said once.
  const named = only ? [] : [...Map.groupBy(fills, reading.nameOf)];
  const rest = named.length - NAMED;
  return (
    <li className="text-label text-muted-foreground">
      {onPlugin === undefined ? (
        <span className="font-medium text-foreground">{label}</span>
      ) : (
        <button
          type="button"
          title={`Show only what ${label} adds`}
          onClick={() => onPlugin(plugin)}
          className="font-medium text-foreground underline-offset-2 hover:underline"
        >
          {label}
        </button>
      )}{" "}
      {(all ? named : named.slice(0, NAMED)).map(([name, [fill]], index) => (
        <span
          key={name}
          title={fill?.id}
          onMouseEnter={() => onHover({ point, ...(fill === undefined ? {} : { id: fill.id }) })}
          onMouseLeave={() => onHover(null)}
        >
          {index === 0 ? "" : ", "}
          {name}
        </span>
      ))}
      {rest > 0 && !all ? (
        <>
          {" "}
          <button
            type="button"
            onClick={() => setAll(true)}
            className="text-muted-foreground underline underline-offset-2"
          >
            +{rest}
          </button>
        </>
      ) : null}
    </li>
  );
}

/** What the SDK says the point takes, once its text is read; null until then and where it says nothing. */
function useTaken(reach: ReturnType<typeof reachOf>): string | null {
  const [taken, setTaken] = useState<string | null>(null);
  const [module, key] = reach?.by === "key" ? [reach.module, reach.key] : [null, null];
  useEffect(() => {
    if (module === null) return undefined;
    let live = true;
    void import("./sdk-types").then(({ takenFrom }) => {
      if (live) setTaken(takenFrom(module, key));
    });
    return () => {
      live = false;
    };
  }, [module, key]);
  return taken;
}

function Code({ children }: { readonly children: string }) {
  return (
    <pre className="max-h-72 overflow-auto rounded-md bg-foreground/[0.04] px-2.5 py-2 font-mono text-caption text-foreground">
      {children}
    </pre>
  );
}

/** What a developer asks of the point: how contributions combine, where it runs, and its code. */
function ForDevelopers({
  point,
  reading,
  code,
  taken,
}: {
  readonly point: AtlasPoint;
  readonly reading: AtlasReading;
  readonly code: string | null;
  readonly taken: string | null;
}) {
  const rows = [
    ["Name", point.name],
    ["Combined by", point.spec.combine],
    [
      "Runs in",
      kernelHosts(point.spec)
        .map((host) => HOST_WORDS[host])
        .join(", "),
    ],
    ["Declared by", point.declaredBy === null ? "kb" : reading.labelOf(point.declaredBy)],
  ] as const;
  return (
    <>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-label">
        {rows.map(([label, said]) => (
          <div key={label} className="contents">
            <dt className="text-faint-foreground">{label}</dt>
            <dd className="min-w-0 break-words text-muted-foreground">{said}</dd>
          </div>
        ))}
      </dl>
      {code === null ? null : <Code>{code}</Code>}
      {taken === null ? null : <Code>{taken}</Code>}
    </>
  );
}

/** The card's last line: what to ask an agent to add here, to copy, and the point's code. */
function AddLine({
  brief,
  coded,
  onCoded,
}: {
  /** The message to an agent for a wish; null where only kb's own extensions can add. */
  readonly brief: ((wish: string) => string) | null;
  readonly coded: boolean;
  readonly onCoded: (coded: boolean) => void;
}) {
  const [wish, setWish] = useState("");
  const copy = () => {
    if (brief !== null) void copyText(brief(wish.trim()), "What an agent needs to build it");
  };
  return (
    <div className="flex items-center gap-1">
      {brief === null ? (
        <span
          title="Only kb's own extensions can add here for now"
          className="flex flex-1 text-faint-foreground"
        >
          <LockSimpleIcon size={13} aria-label="Only kb's own extensions can add here for now" />
        </span>
      ) : (
        <>
          <label className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md border border-border bg-background px-2 py-1 has-focus-visible:kb-ring">
            <PlusIcon size={12} className="shrink-0 text-faint-foreground" aria-hidden />
            <input
              value={wish}
              onChange={(event) => setWish(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !isCompositionKey(event.nativeEvent)) copy();
              }}
              aria-label="What would you add here?"
              className="min-w-0 flex-1 bg-transparent text-meta text-foreground outline-none"
            />
          </label>
          <IconButton label="Copy for an agent" icon={CopyIcon} size="md" onClick={copy} />
        </>
      )}
      <IconButton
        label="Code and details"
        icon={CodeIcon}
        size="md"
        aria-pressed={coded}
        onClick={() => onCoded(!coded)}
      />
    </div>
  );
}

/** Where to see a point that is not on screen, and the way there. */
function Seen({
  point,
  onShow,
}: {
  readonly point: AtlasPoint;
  readonly onShow: CardActions["onShow"];
}) {
  const { seen } = point.about;
  if (seen === undefined || onShow === undefined) return null;
  const { on, how } = seen;
  return (
    <div className="flex flex-col items-start gap-1.5">
      {how === undefined ? null : <p className="text-label text-muted-foreground">{how}</p>}
      {on === undefined ? null : (
        <Button onClick={() => onShow({ on, ...(how === undefined ? {} : { how }) })}>
          <span className="flex items-center gap-1.5">
            <ArrowRightIcon size={12} />
            Show me
          </span>
        </Button>
      )}
    </div>
  );
}

/** One point, opened: what it is for, who added to it, and how to add to it. */
export function PointCard({
  point,
  reading,
  by,
  onScreen,
  onHover,
  onPlugin,
  onShow,
}: CardActions & {
  readonly point: AtlasPoint;
  readonly reading: AtlasReading;
  /** The one plugin whose additions are shown, or null for everyone's. */
  readonly by: string | null;
  /** Whether the map draws it now. */
  readonly onScreen: boolean;
}) {
  const [coded, setCoded] = useState(false);
  const reach = reachOf(point, reading.served);
  const code = reachCode(point, reach);
  const taken = useTaken(reach);
  const added = [...fillsByPlugin(point, by)];
  const { arrange } = point.about;
  return (
    <div className="flex flex-col gap-3.5 px-3 pb-4 pt-1">
      <p className="text-meta text-muted-foreground">{point.about.summary}</p>
      {onScreen ? null : <Seen point={point} onShow={onShow} />}
      {typeof arrange === "string" && /^\/(?![\\/])/u.test(arrange) && (
        <Button className="self-start" onClick={() => navigate(arrange)}>
          Arrange
        </Button>
      )}
      {added.length === 0 ? null : (
        <ul className="flex flex-col gap-1.5">
          {added.map(([plugin, fills]) => (
            <Added
              key={plugin}
              point={point.name}
              plugin={plugin}
              fills={fills}
              reading={reading}
              onHover={onHover}
              onPlugin={onPlugin}
            />
          ))}
        </ul>
      )}
      <AddLine
        brief={
          code === null
            ? null
            : (wish) => agentBrief(point, { wish, reach, takes: taken, labelOf: reading.labelOf })
        }
        coded={coded}
        onCoded={setCoded}
      />
      {coded ? <ForDevelopers point={point} reading={reading} code={code} taken={taken} /> : null}
    </div>
  );
}
