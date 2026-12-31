/**
 * The keys over a phone's keyboard (DESIGN-UI.md → Keys over the keyboard):
 * what a keyboard with Tab, ⌘ and arrows does to the text being edited and
 * to its row, as a row of keys a finger presses. Each runs what that key
 * runs (`applyEditingIntent`, the text's own triggers and history), and one
 * that could do nothing here is dimmed. While a trigger is open its picks
 * take their place.
 */
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ArrowUUpLeftIcon,
  ArrowUUpRightIcon,
  BracketsSquareIcon,
  CheckSquareIcon,
  HashIcon,
  KeyboardIcon,
  LineVerticalIcon,
  TextIndentIcon,
  TextOutdentIcon,
  XIcon,
  type IconProps,
} from "@phosphor-icons/react";
import { useEffect, useLayoutEffect, type ComponentType, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  browserHost,
  cn,
  EDGE_FADE_CLASS,
  type EditedText,
  getCaretSerializedOffset,
  isProjectedRow,
  keysPlace,
  nodeOfInstance,
  type RowWay,
  useEdgeFade,
  useEditedText,
  useNothingHovers,
  usePageGraph,
  useVisibleFrame,
} from "@kb/ui-sdk";
import { applyEditingIntent } from "./editing-intents";
import type { EditingIntent } from "./editing-keymap";
import { useOutlineStore } from "./outline.store";
import { commandsOf } from "./slash-trigger";

type Icon = ComponentType<IconProps>;

/** How tall the row of keys is: a finger, and its line above. */
const TALL = 47;

/** What the keys act on: the text being edited, and its row where it is one's own. */
interface Edited {
  readonly text: EditedText;
  readonly row: { readonly nodeId: string; readonly instanceKey: string } | null;
  /** The node menu's commands for the row: a key asks no other rule than they do. */
  readonly offered: ReadonlySet<string>;
  /** Whether the row, where it is one of the tree's, has a place to go that way. */
  readonly goes: (way: RowWay) => boolean;
}

interface TextKey {
  readonly label: string;
  readonly icon: Icon;
  readonly can: (edited: Edited) => boolean;
  readonly press: (edited: Edited) => void;
}

/** Where an open trigger's picks stand: among the keys. */
const standIn = keysPlace.set;

/** A key that does to the row what a key of the keyboard does. */
const onRow = (
  label: string,
  icon: Icon,
  can: TextKey["can"],
  intent: (nodeId: string, cursor: number) => EditingIntent,
): TextKey => ({
  label,
  icon,
  can: (edited) => edited.row !== null && can(edited),
  press: ({ text, row }) => {
    const el = text.element();
    if (row === null || el === null) return;
    applyEditingIntent(intent(row.nodeId, getCaretSerializedOffset(el)), el);
  },
});

/** A key that types what opens one of the text's triggers. */
const opening = (label: string, icon: Icon, opener: string): TextKey => ({
  label,
  icon,
  can: ({ text }) => text.opens(opener),
  press: ({ text }) => text.type(opener),
});

const stepping = (label: string, icon: Icon, direction: "undo" | "redo"): TextKey => ({
  label,
  icon,
  can: ({ text }) => text.steps(direction),
  press: ({ text }) => text.step(direction),
});

const UNDO = stepping("Undo", ArrowUUpLeftIcon, "undo");
const REDO = stepping("Redo", ArrowUUpRightIcon, "redo");

/** A stroke the icon set has only upright, leaning as the character does. */
const SlashIcon = (props: IconProps) => <LineVerticalIcon {...props} className="rotate-[24deg]" />;

/** Out of what a trigger offers: its opener and its query go from the text. */
const DROP: Pick<TextKey, "press"> = { press: ({ text }) => text.drop?.() };

/** The keys in their order, in groups with a line between them. */
const KEYS: readonly (readonly TextKey[])[] = [
  [
    onRow(
      "Outdent",
      TextOutdentIcon,
      ({ goes, offered }) => offered.has("outdent") && goes("out"),
      (nodeId, cursor) => ({ type: "outdent", nodeId, cursor }),
    ),
    onRow(
      "Indent",
      TextIndentIcon,
      ({ goes, offered }) => offered.has("indent") && goes("in"),
      (nodeId, cursor) => ({ type: "indent", nodeId, cursor }),
    ),
  ],
  [
    opening("Add tag", HashIcon, "#"),
    opening("Link a node", BracketsSquareIcon, "[["),
    opening("Commands", SlashIcon, "/"),
  ],
  [
    UNDO,
    onRow(
      "Move up",
      ArrowUpIcon,
      ({ goes, offered }) => offered.has("indent") && goes("up"),
      (nodeId) => ({ type: "moveUp", nodeId }),
    ),
    onRow(
      "Move down",
      ArrowDownIcon,
      ({ goes, offered }) => offered.has("indent") && goes("down"),
      (nodeId) => ({ type: "moveDown", nodeId }),
    ),
    onRow(
      "Check",
      CheckSquareIcon,
      ({ offered }) => offered.has("toggle-check"),
      (nodeId) => ({ type: "toggleCheck", nodeId }),
    ),
    REDO,
  ],
];

function editedOf(text: EditedText): Edited {
  const { instanceKey } = text;
  if (instanceKey === undefined) return { text, row: null, offered: new Set(), goes: () => false };
  const nodeId = nodeOfInstance(instanceKey);
  return {
    text,
    row: { nodeId, instanceKey },
    offered: new Set(commandsOf(nodeId).map(({ id }) => id)),
    goes: (way) => !isProjectedRow(instanceKey) && browserHost().writes.mayMove(nodeId, way),
  };
}

/** Done writing: a row is selected, as Escape leaves it, and a value keeps what was typed. */
function hideKeyboard({ text, row }: Edited): void {
  if (row === null) text.element()?.blur();
  else useOutlineStore.getState().leaveText(row.nodeId, row.instanceKey);
}

function KeyButton({
  label,
  icon: Glyph,
  disabled,
  className,
  onPress,
}: {
  readonly label: string;
  readonly icon: Icon;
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
        "relative grid size-[46px] shrink-0 touch-manipulation place-items-center text-foreground transition-opacity duration-150 disabled:kb-idle",
        "before:absolute before:inset-1 before:rounded-lg enabled:active:before:bg-foreground/10",
        className,
      )}
    >
      <Glyph size={21} aria-hidden />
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
  edited,
  onPress,
}: {
  readonly edited: Edited;
  readonly onPress: (key: TextKey) => void;
}) {
  const fade = useEdgeFade();
  let late = 0;
  return (
    <div
      ref={fade}
      className={cn(EDGE_FADE_CLASS, "flex min-w-0 flex-1 items-center overflow-x-auto")}
    >
      {KEYS.map((group, i) => (
        <div
          key={group[0]?.label}
          className={cn("flex items-center", i > 0 && "ml-1 border-l border-border/70 pl-1")}
        >
          {group.map((key) => (
            <span
              key={key.label}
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
    </div>
  );
}

function Keys({ text }: { readonly text: EditedText }): ReactNode {
  const { top, left, width, height } = useVisibleFrame();
  // What a key may do changes with the graph, not only with the text.
  usePageGraph(({ wireNodes }) => wireNodes);
  const edited = editedOf(text);
  useCaretInView(text, top + height - TALL);
  const picking = text.drop !== null;
  // A key acts on the text it was drawn for, and only while that is the one written in.
  const press = (key: Pick<TextKey, "press">) => {
    if (text.element() !== null) key.press(edited);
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
        <KeyButton label="Back to the keys" icon={XIcon} onPress={() => press(DROP)} />
      ) : (
        <KeyRow edited={edited} onPress={press} />
      )}
      <div ref={standIn} className={picking ? "flex min-w-0 flex-1 items-center" : "hidden"} />
      {/* A pick taken back brings its trigger back: the way on from there stays at hand. */}
      {picking &&
        text.steps("redo") &&
        [UNDO, REDO].map((key) => (
          <KeyButton
            key={key.label}
            label={key.label}
            icon={key.icon}
            disabled={!key.can(edited)}
            onPress={() => press(key)}
          />
        ))}
      <KeyButton
        label="Hide keyboard"
        icon={KeyboardIcon}
        className="border-l border-border text-muted-foreground"
        onPress={() => press({ press: hideKeyboard })}
      />
    </div>,
    document.body,
  );
}

/** The keys, while a text of the outline is edited and a finger is what presses. */
export function TextKeys() {
  const byFinger = useNothingHovers();
  const text = useEditedText();
  return byFinger && text !== null ? <Keys text={text} /> : null;
}
