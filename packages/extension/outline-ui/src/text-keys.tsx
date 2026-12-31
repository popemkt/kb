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
  asInstance,
  cn,
  EDGE_FADE_CLASS,
  type EditedText,
  getCaretSerializedOffset,
  isProjectedRow,
  keysPlace,
  nodeOfInstance,
  useEdgeFade,
  useEditedText,
  useNothingHovers,
  usePageGraph,
  useVisibleFrame,
} from "@kb/ui-sdk";
import { applyEditingIntent } from "./editing-intents";
import type { EditingIntent } from "./editing-keymap";
import { outlineNodes, useOutlineStore } from "./outline.store";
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
  /** Where the row stands among its parent's; -1 where it is not one of the tree's. */
  readonly at: number;
  readonly last: number;
}

interface TextKey {
  readonly label: string;
  readonly icon: Icon;
  readonly can: (edited: Edited) => boolean;
  readonly press: (edited: Edited) => void;
}

/** Where an open trigger's picks stand: among the keys. */
const standIn = keysPlace.set;

const field = () => asInstance(document.activeElement, HTMLElement);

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
  press: ({ row }) => {
    const el = field();
    if (row === null || el === undefined) return;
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

/** A stroke the icon set has only upright, leaning as the character does. */
const SlashIcon = (props: IconProps) => <LineVerticalIcon {...props} className="rotate-[24deg]" />;

/** The keys in their order, in groups with a line between them. */
const KEYS: readonly (readonly TextKey[])[] = [
  [
    onRow(
      "Outdent",
      TextOutdentIcon,
      ({ at, offered }) => at >= 0 && offered.has("outdent"),
      (nodeId, cursor) => ({ type: "outdent", nodeId, cursor }),
    ),
    onRow(
      "Indent",
      TextIndentIcon,
      ({ at, offered }) => at > 0 && offered.has("indent"),
      (nodeId, cursor) => ({ type: "indent", nodeId, cursor }),
    ),
  ],
  [
    opening("Add tag", HashIcon, "#"),
    opening("Link a node", BracketsSquareIcon, "[["),
    opening("Commands", SlashIcon, "/"),
  ],
  [
    stepping("Undo", ArrowUUpLeftIcon, "undo"),
    onRow(
      "Move up",
      ArrowUpIcon,
      ({ at, offered }) => at > 0 && offered.has("indent"),
      (nodeId) => ({ type: "moveUp", nodeId }),
    ),
    onRow(
      "Move down",
      ArrowDownIcon,
      ({ at, last, offered }) => at >= 0 && at < last && offered.has("indent"),
      (nodeId) => ({ type: "moveDown", nodeId }),
    ),
    onRow(
      "Check",
      CheckSquareIcon,
      ({ offered }) => offered.has("toggle-check"),
      (nodeId) => ({ type: "toggleCheck", nodeId }),
    ),
    stepping("Redo", ArrowUUpRightIcon, "redo"),
  ],
];

function editedOf(text: EditedText): Edited {
  const { instanceKey } = text;
  if (instanceKey === undefined) return { text, row: null, offered: new Set(), at: -1, last: -1 };
  const nodeId = nodeOfInstance(instanceKey);
  const nodes = outlineNodes();
  const parentId = nodes.get(nodeId)?.parentId ?? null;
  const beside = parentId === null ? [] : (nodes.get(parentId)?.children ?? []);
  return {
    text,
    row: { nodeId, instanceKey },
    offered: new Set(commandsOf(nodeId).map(({ id }) => id)),
    at: isProjectedRow(instanceKey) ? -1 : beside.indexOf(nodeId),
    last: beside.length - 1,
  };
}

/** Done writing: a row is selected, as Escape leaves it, and a value keeps what was typed. */
function hideKeyboard({ row }: Edited): void {
  if (row === null) field()?.blur();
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
function useCaretInView(end: number): void {
  useLayoutEffect(() => {
    const page = document.documentElement.style;
    page.setProperty("--kb-under-keys", `${Math.max(0, window.innerHeight - end)}px`);
    return () => void page.removeProperty("--kb-under-keys");
  }, [end]);
  // As it is typed in, and as the keys come or the keyboard under them grows.
  useEffect(() => {
    const el = field();
    const caret = document.getSelection();
    if (el === undefined || caret === null || caret.rangeCount === 0) return;
    const line = caret.getRangeAt(0).getClientRects()[0] ?? el.getBoundingClientRect();
    const over = line.bottom + 8 - end;
    if (over > 0) el.closest("[data-main-region]")?.scrollBy({ top: over });
  });
}

function KeyRow({ edited }: { readonly edited: Edited }) {
  const fade = useEdgeFade();
  let late = 0;
  return (
    <div
      ref={fade}
      className={cn(
        EDGE_FADE_CLASS,
        "flex min-w-0 flex-1 items-center overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
      )}
    >
      {KEYS.map((group, i) => (
        <div
          key={group[0]?.label}
          className={cn("flex items-center", i > 0 && "ml-1 border-l border-border/70 pl-1")}
        >
          {group.map(({ label, icon, can, press }) => (
            <span
              key={label}
              className="kb-surface-enter"
              style={{ animationDelay: `${late++ * 14}ms` }}
            >
              <KeyButton
                label={label}
                icon={icon}
                disabled={!can(edited)}
                onPress={() => press(edited)}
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
  useCaretInView(top + height - TALL);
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
      {text.drop === null ? (
        <KeyRow edited={edited} />
      ) : (
        <KeyButton label="Back to the keys" icon={XIcon} onPress={text.drop} />
      )}
      <div
        ref={standIn}
        className={text.drop === null ? "hidden" : "flex min-w-0 flex-1 items-center"}
      />
      <KeyButton
        label="Hide keyboard"
        icon={KeyboardIcon}
        className="border-l border-border text-muted-foreground"
        onPress={() => hideKeyboard(edited)}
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
