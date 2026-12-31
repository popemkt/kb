/**
 * The keys over a phone's keyboard (DESIGN-UI.md → Keys over the keyboard):
 * what a keyboard with Tab, ⌘ and arrows does to the text being edited and
 * to its row, as a row of keys a finger presses. Each runs what that key
 * runs (`applyEditingIntent`, the text's own triggers and history), and one
 * that could do nothing here is dimmed. While a trigger is open its picks
 * take their place.
 */
import { KeyboardIcon, SlidersHorizontalIcon, XIcon } from "@phosphor-icons/react";
import { useEffect, useLayoutEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  cn,
  EDGE_FADE_CLASS,
  type EditedText,
  keysPlace,
  useEdgeFade,
  useGraphRead,
  useVisibleFrame,
} from "@kb/ui-sdk";
import { useOutlineStore } from "./outline.store";
import { commandsOf } from "./slash-trigger";
import { type Edited, editedOf, everyKey, ownKey, type TextKey } from "./text-key";
import { TextKeysEditor } from "./text-keys-editor";
import { keyGroups } from "./text-keys-order";
import { arrangeKeys, keysOf } from "./text-keys-session";

/** How tall the row of keys is: a finger, and its line above. */
const TALL = 47;

/** Where an open trigger's picks stand: among the keys. */
const standIn = keysPlace.set;

/** Out of what a trigger offers: its opener and its query go from the text. */
const DROP: Pick<TextKey, "press"> = { press: ({ text }) => text.drop?.() };

/** The keys as stored, in their groups. Commands are read only where one is among them. */
function drawnKeys(keys: readonly string[], { row }: Edited): readonly (readonly TextKey[])[] {
  let commands: ReturnType<typeof everyKey>["keys"] | undefined;
  return keyGroups(keys, (id) => {
    const own = ownKey(id);
    if (own || row === null) return own;
    commands ??= everyKey(commandsOf(row.nodeId, "every")).keys;
    return commands.get(id);
  });
}

/** Done writing: a row is selected, as Escape leaves it, and a value keeps what was typed. */
function hideKeyboard({ text, row }: Edited): void {
  if (row === null) text.element()?.blur();
  else useOutlineStore.getState().leaveText(row.nodeId, row.instanceKey);
}

function KeyButton({
  label,
  icon,
  disabled,
  className,
  onPress,
}: {
  readonly label: string;
  readonly icon: ReactNode;
  readonly disabled?: boolean;
  readonly className?: string;
  readonly onPress: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      tabIndex={-1}
      onClick={onPress}
      className={cn(
        "relative grid size-[46px] shrink-0 touch-manipulation place-items-center text-foreground transition-opacity duration-150 disabled:kb-idle [&_svg]:size-[21px]",
        "before:absolute before:inset-1 before:rounded-lg enabled:active:before:bg-foreground/10",
        className,
      )}
    >
      {icon}
    </button>
  );
}

/** Keep the line being written clear of the keys, which stand over the page's end. */
function useCaretInView(text: EditedText, end: number): void {
  useLayoutEffect(() => {
    const page = document.documentElement.style;
    page.setProperty("--kb-under-keys", `${Math.max(0, window.innerHeight - end)}px`);
    return () => void page.removeProperty("--kb-under-keys");
  }, [end]);
  // As it is typed in, and as the keys come or the keyboard under them grows.
  useEffect(() => {
    const el = text.element();
    const caret = document.getSelection();
    if (el === null || caret === null || caret.rangeCount === 0) return;
    const line = caret.getRangeAt(0).getClientRects()[0] ?? el.getBoundingClientRect();
    const over = line.bottom + 8 - end;
    if (over > 0) el.closest("[data-main-region]")?.scrollBy({ top: over });
  });
}

function KeyRow({
  groups,
  edited,
  onPress,
}: {
  readonly groups: readonly (readonly TextKey[])[];
  readonly edited: Edited;
  readonly onPress: (key: Pick<TextKey, "press">) => void;
}) {
  const fade = useEdgeFade();
  let late = 0;
  return (
    <div
      ref={fade}
      className={cn(EDGE_FADE_CLASS, "flex min-w-0 flex-1 items-center overflow-x-auto")}
    >
      {groups.map((group, i) => (
        <div
          key={group[0]?.id}
          className={cn("flex items-center", i > 0 && "ml-1 border-l border-border/70 pl-1")}
        >
          {group.map((key) => (
            <span
              key={key.id}
              data-key-name={key.id}
              className="kb-surface-enter"
              style={{ animationDelay: `${late++ * 14}ms` }}
            >
              <KeyButton
                label={key.label}
                icon={key.icon}
                disabled={!key.can(edited)}
                onPress={() => onPress(key)}
              />
            </span>
          ))}
        </div>
      ))}
      <KeyButton
        label="Arrange keys"
        icon={<SlidersHorizontalIcon />}
        className={cn(
          "text-muted-foreground",
          groups.length > 0 && "ml-1 border-l border-border/70",
        )}
        onPress={() => onPress({ press: arrangeKeys })}
      />
    </div>
  );
}

/** The keys for `text`, which is the one being written in. */
function TextKeysRow({ text }: { readonly text: EditedText }): ReactNode {
  const { top, left, width, height } = useVisibleFrame();
  // What a key may do changes with the graph, not only with the text.
  const { schema } = useGraphRead();
  const edited = editedOf(text);
  useCaretInView(text, top + height - TALL);
  const picking = text.drop !== null;
  // A key acts on the text it was drawn for, and only while that is the one written in.
  const press = (key: Pick<TextKey, "press">) => {
    if (text.element() === null) return;
    text.settle();
    key.press(edited);
  };
  return createPortal(
    <div
      role="toolbar"
      aria-label="Editing keys"
      data-text-keys=""
      className="fixed z-30 flex border-t border-border bg-popover text-popover-foreground"
      style={{ top: top + height - TALL, left, width, height: TALL }}
      // The text keeps the caret, and with it the keyboard under the keys.
      onMouseDown={(e) => e.preventDefault()}
    >
      {picking ? (
        <KeyButton label="Back to the keys" icon={<XIcon />} onPress={() => press(DROP)} />
      ) : (
        <KeyRow groups={drawnKeys(keysOf(schema), edited)} edited={edited} onPress={press} />
      )}
      <div ref={standIn} className={picking ? "flex min-w-0 flex-1 items-center" : "hidden"} />
      {/* A pick taken back brings its trigger back: the way on from there stays at hand. */}
      {picking &&
        text.steps("redo") &&
        ["undo", "redo"]
          .flatMap((id) => ownKey(id) ?? [])
          .map((key) => (
            <KeyButton
              key={key.id}
              label={key.label}
              icon={key.icon}
              disabled={!key.can(edited)}
              onPress={() => press(key)}
            />
          ))}
      <KeyButton
        label="Hide keyboard"
        icon={<KeyboardIcon />}
        className="border-l border-border text-muted-foreground"
        onPress={() => press({ press: hideKeyboard })}
      />
    </div>,
    document.body,
  );
}

/** What stands over the keyboard: the keys for `text`, or, with none written in, the keys being arranged. */
export const TextKeysDock = ({ text }: { readonly text: EditedText | null }): ReactNode =>
  text === null ? <TextKeysEditor /> : <TextKeysRow text={text} />;
