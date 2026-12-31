/**
 * The keys over a phone's keyboard, being arranged (DESIGN-UI.md → Keys over
 * the keyboard): the row opens up where it is and shows every key it has,
 * and the spare ones take the keyboard's place.
 */
import { ArrowLeftIcon, ArrowRightIcon, LineVerticalIcon } from "@phosphor-icons/react";
import {
  Component,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import {
  Button,
  cn,
  prefersReducedMotion,
  SearchField,
  useDismiss,
  isSpent,
  useGraphRead,
  usePath,
  useVisibleFrame,
} from "@kb/ui-sdk";
import { glideFrom, stopGliding } from "./layout-glide";
import { everyKey, type KeyFace } from "./text-key";
import { useArrangingKeys } from "./text-keys-arranging";
import { type Carry, useCarriedKey } from "./text-keys-drag";
import { LINE, namedKeys, sameKeys, SHIPPED, storedKeys, withKey } from "./text-keys-order";
import { endArrangingKeys, keysOf, whereIn, writeKeys } from "./text-keys-session";

type Session = NonNullable<ReturnType<typeof useArrangingKeys.getState>>;

const DIVIDER: KeyFace = { id: LINE, label: "Divider", icon: <LineVerticalIcon /> };

interface Watched {
  readonly root: RefObject<HTMLElement | null>;
  /** What is drawn, and in what order. */
  readonly drawn: string;
  /** Where the keys were before any of this was drawn. */
  readonly was: ReadonlyMap<string, DOMRect>;
}

/** Whatever changes the row (a drag, a tap, Undo), what it moves glides from where it was. */
class KeysGlide extends Component<Watched> {
  override componentDidMount() {
    this.slide(this.props.was);
  }
  override getSnapshotBeforeUpdate({ drawn }: Watched) {
    if (drawn === this.props.drawn) return null;
    const before = whereIn(this.props.root.current);
    // A key let go comes from the hand.
    for (const [name, box] of whereIn(document.querySelector("[data-key-in-hand]")))
      before.set(name, box);
    stopGliding();
    return before;
  }
  override componentDidUpdate(_was: Watched, _state: unknown, before: Map<string, DOMRect> | null) {
    if (before) this.slide(before);
  }
  override componentWillUnmount() {
    stopGliding();
  }
  private slide(before: ReadonlyMap<string, DOMRect>) {
    if (prefersReducedMotion()) return;
    for (const el of this.props.root.current?.querySelectorAll<HTMLElement>("[data-key-name]") ??
      []) {
      const from = before.get(el.dataset.keyName ?? "");
      if (!from) continue;
      const to = el.getBoundingClientRect();
      glideFrom(
        el,
        from.x + from.width / 2 - to.x - to.width / 2,
        from.y + from.height / 2 - to.y - to.height / 2,
      );
    }
  }
  override render() {
    return null;
  }
}

/** A key of the row, or a line between two, to press or to carry. */
function RowPiece({
  face,
  at,
  name,
  selected,
  carried,
  onPress,
}: {
  readonly face: KeyFace;
  readonly at: number;
  readonly name: string;
  readonly selected: boolean;
  /** The place kept for the key in the hand. */
  readonly carried: boolean;
  readonly onPress: () => void;
}) {
  const line = face.id === LINE;
  return (
    <button
      type="button"
      aria-label={face.label}
      aria-pressed={selected}
      data-key-id={face.id}
      data-key-at={at}
      data-key-name={name}
      // A pointer's press is the drag's to read; this is a keyboard's, or a screen reader's.
      onClick={(e) => e.detail === 0 && onPress()}
      className={cn(
        "relative grid h-[46px] shrink-0 touch-none place-items-center select-none in-data-scrolls:touch-pan-y",
        line ? "w-5" : "w-[46px]",
      )}
    >
      {line ? (
        <i
          aria-hidden
          className={cn(
            "h-6 w-px bg-muted-foreground",
            (selected || carried) && "w-0.5 bg-primary",
          )}
        />
      ) : (
        <span
          aria-hidden
          className={cn(
            "grid size-10 place-items-center rounded-lg border border-border bg-muted [&_svg]:size-[21px]",
            selected && "border-primary",
            carried && "border-dashed border-primary bg-transparent [&_svg]:invisible",
          )}
        >
          {face.icon}
        </span>
      )}
    </button>
  );
}

const CHIP =
  "flex h-9 items-center gap-2 rounded-lg border border-border bg-background pr-3 pl-2.5 text-ui whitespace-nowrap select-none [&_svg]:size-[18px]";

function Face({ label, icon }: KeyFace) {
  return (
    <>
      {icon}
      <span>{label}</span>
    </>
  );
}

/** What can be done with the key that was tapped. */
function KeyOptions({
  face,
  at,
  count,
  move,
}: {
  readonly face: KeyFace;
  readonly at: number;
  readonly count: number;
  readonly move: (to: number | null) => void;
}) {
  return (
    <>
      <b className="mr-auto min-w-0 truncate font-semibold">{face.label}</b>
      <Button aria-label="Move left" disabled={at === 0} onClick={() => move(at - 1)}>
        <ArrowLeftIcon size={16} aria-hidden />
      </Button>
      <Button aria-label="Move right" disabled={at === count - 1} onClick={() => move(at + 1)}>
        <ArrowRightIcon size={16} aria-hidden />
      </Button>
      <Button onClick={() => move(null)}>Take off</Button>
    </>
  );
}

function Header({ stored, edit }: Pick<Session, "edit"> & { readonly stored: readonly string[] }) {
  const { undo, redo } = edit.writes.history();
  return (
    <div className="flex h-[52px] shrink-0 items-center gap-1.5 pr-2.5 pl-3.5">
      <b className="mr-auto min-w-0 truncate font-semibold">Arrange keys</b>
      {!sameKeys(stored, SHIPPED) && (
        <Button variant="ghost" onClick={() => void writeKeys(null)}>
          Reset
        </Button>
      )}
      <Button disabled={undo.every(isSpent)} onClick={() => void edit.writes.undo()}>
        Undo
      </Button>
      <Button disabled={redo.every(isSpent)} onClick={() => void edit.writes.redo()}>
        Redo
      </Button>
      <Button variant="primary" onClick={() => endArrangingKeys(true)}>
        Done
      </Button>
    </div>
  );
}

/** The keys that are not in the row, and where one of the row is let go to join them. */
function Spare({
  keys,
  carry,
  head,
  onAdd,
}: {
  readonly keys: readonly KeyFace[];
  readonly carry: Carry | null;
  readonly head: ReactNode;
  readonly onAdd: (id: string) => void;
}) {
  return (
    <section
      aria-label="Not in the row"
      className={cn(
        "flex h-64 min-h-28 shrink flex-col border-t border-border bg-muted pt-2",
        carry?.from !== null &&
          carry?.to === null &&
          "outline-1 -outline-offset-4 outline-primary outline-dashed",
      )}
    >
      <div className="mb-2 flex min-h-9 shrink-0 items-center gap-2 px-3">{head}</div>
      <div className="flex min-h-0 flex-wrap content-start gap-1.5 overflow-y-auto px-3 pb-6">
        {keys.map((face) => {
          const carried = carry?.from === null && carry.id === face.id;
          return (
            <button
              key={face.id}
              type="button"
              data-key-id={face.id}
              data-key-name={carried || face.id === LINE ? undefined : face.id}
              onClick={(e) => e.detail === 0 && onAdd(face.id)}
              className={cn(CHIP, "touch-pan-y", carried && "border-dashed border-primary")}
            >
              <Face {...face} />
            </button>
          );
        })}
        {keys.length === 0 && (
          <small className="text-label text-muted-foreground">Nothing found.</small>
        )}
      </div>
    </section>
  );
}

/** The key in the hand, over the finger that covers it. */
function InHand({ face, name, carry }: { face: KeyFace; name: string; carry: Carry }) {
  return createPortal(
    <div
      data-key-in-hand=""
      className="pointer-events-none fixed top-0 left-0 z-50"
      style={{
        transform: `translate(${carry.x}px, ${carry.y - (carry.byFinger ? 48 : 30)}px) translate(-50%, -50%)`,
      }}
    >
      <div data-key-name={name} className={cn(CHIP, "border-primary bg-popover shadow-lifted")}>
        <Face {...face} />
      </div>
    </div>,
    document.body,
  );
}

/** The page's end stays clear of all this, as it does of the keys. */
function useRoomUnder(dock: RefObject<HTMLElement | null>, below: number) {
  useLayoutEffect(() => {
    const page = document.documentElement.style;
    const tall = dock.current?.offsetHeight ?? 0;
    page.setProperty("--kb-under-keys", `${tall + Math.max(0, below)}px`);
  });
  useLayoutEffect(
    () => () => void document.documentElement.style.removeProperty("--kb-under-keys"),
    [],
  );
}

/** On a low screen all but the head scrolls, and says so: a swipe over the row's keys is a scroll then. */
function useScrolls() {
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = body.current;
    el?.toggleAttribute("data-scrolls", el.scrollHeight > el.clientHeight);
  });
  return body;
}

/** The keys are arranged on the page this began on: going to another, or its outline going, ends it. */
function useEndsWithPage() {
  const path = usePath();
  const drawnOn = useRef<string | null>(null);
  useEffect(() => {
    drawnOn.current = path;
    return () => {
      drawnOn.current = null;
      // React may take an effect off and put it on again with nothing gone.
      queueMicrotask(() => drawnOn.current !== path && endArrangingKeys(false));
    };
  }, [path]);
}

/** What the editor counts as itself. */
const INSIDE = { inside: ["[data-arrange-keys]"], trigger: null };

function Editor({ was, edit, commands }: Session) {
  useEndsWithPage();
  const body = useScrolls();
  const { schema } = useGraphRead();
  const { top, left, width, height } = useVisibleFrame();
  const [selected, select] = useState<string | null>(null);
  const [search, find] = useState("");
  const stored = keysOf(schema);
  const { keys: all, offered } = everyKey(commands);
  const keep = (next: readonly string[]) => {
    if (!sameKeys(next, stored)) void writeKeys(next);
  };
  const { dock, carry, putBack } = useCarriedKey(storedKeys(stored), {
    drop: ({ id, from, to }) => {
      select(null);
      if (from !== null || to !== null) keep(withKey(stored, id, from, to));
    },
    tap: ({ id, from }) => {
      const name = namedKeys(stored).find(({ at }) => at === from)?.name ?? null;
      select(name === selected ? null : name);
      if (from === null) keep([...stored, id]);
    },
  });
  useRoomUnder(dock, window.innerHeight - top - height);
  // The keyboard goes as the focus comes here, and Escape is Done.
  useLayoutEffect(() => dock.current?.focus({ preventScroll: true }), [dock]);
  useDismiss(true, INSIDE, (by) => endArrangingKeys(by === "escape"));

  const faceOf = (id: string) => (id === LINE ? DIVIDER : all.get(id));
  const held = carry ? withKey(stored, carry.id, carry.from, carry.to) : stored;
  const inRow = namedKeys(held).flatMap((key) => {
    const face = faceOf(key.id);
    return face ? [{ ...key, face }] : [];
  });
  const term = search.trim().toLowerCase();
  const spare = [...all.values(), DIVIDER].filter(({ id, label }) => {
    if (stored.includes(id) && id !== LINE) return false;
    return term === "" ? id === LINE || offered.has(id) : label.toLowerCase().includes(term);
  });
  const chosen = carry ? undefined : inRow.find(({ name }) => name === selected);
  // Over the editor, the options of a key, or the key in the hand: Escape takes one at a time.
  useDismiss(chosen !== undefined, INSIDE, () => select(null));
  useDismiss(carry !== null, INSIDE, putBack);
  const handFace = carry ? faceOf(carry.id) : undefined;
  return createPortal(
    <div
      ref={dock}
      role="dialog"
      aria-label="Arrange keys"
      data-arrange-keys=""
      tabIndex={-1}
      className="fixed z-30 flex flex-col border-t border-border bg-popover text-ui text-popover-foreground outline-none"
      style={{ left, width, maxHeight: height, bottom: window.innerHeight - top - height }}
    >
      <KeysGlide
        root={dock}
        was={was}
        drawn={[...inRow.map(({ name }) => name), "", ...spare.map(({ id }) => id)].join(" ")}
      />
      <Header stored={stored} edit={edit} />
      <div ref={body} className="flex min-h-0 flex-col overflow-y-auto">
        <div
          data-key-row=""
          className="flex min-h-[47px] shrink-0 flex-wrap content-start border-t border-border"
        >
          {inRow.map(({ face, name, at }) => (
            <RowPiece
              key={name}
              face={face}
              name={name}
              at={at}
              selected={name === chosen?.name}
              carried={carry !== null && carry.to === at}
              onPress={() => select(name === selected ? null : name)}
            />
          ))}
        </div>
        <Spare
          keys={spare}
          carry={carry}
          onAdd={(id) => keep([...stored, id])}
          head={
            chosen ? (
              <KeyOptions
                face={chosen.face}
                at={chosen.at}
                count={stored.length}
                move={(to) => {
                  const next = withKey(stored, chosen.id, chosen.at, to);
                  select(to === null ? null : (namedKeys(next)[to]?.name ?? null));
                  keep(next);
                }}
              />
            ) : (
              <>
                <b className="mr-auto font-semibold">Not in the row</b>
                <SearchField
                  label="Find a key"
                  className="h-9 w-36 rounded-md border border-border bg-background px-2 py-0"
                  value={search}
                  onChange={find}
                />
              </>
            )
          }
        />
      </div>
      {carry && handFace && (
        <InHand
          face={handFace}
          name={namedKeys(held).find(({ at }) => at === carry.to)?.name ?? carry.id}
          carry={carry}
        />
      )}
    </div>,
    document.body,
  );
}

/** The editor of the keys, while they are being arranged. */
export function TextKeysEditor() {
  const session = useArrangingKeys();
  return session && <Editor {...session} />;
}
