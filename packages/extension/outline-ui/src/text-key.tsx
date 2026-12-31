/**
 * What a key over a phone's keyboard is, and which there are: kb's own, and
 * every command of the row's node menu (`commandsOf`), a plugin's among them,
 * so a new command is a key without saying so.
 */
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ArrowUUpLeftIcon,
  ArrowUUpRightIcon,
  BracketsSquareIcon,
  CheckSquareIcon,
  HashIcon,
  LineVerticalIcon,
  TextIndentIcon,
  TextOutdentIcon,
  type IconProps,
} from "@phosphor-icons/react";
import type { ComponentType, ReactNode } from "react";
import {
  browserHost,
  type EditedText,
  getCaretSerializedOffset,
  isProjectedRow,
  type NodeCommandListing,
  nodeOfInstance,
  type RowWay,
} from "@kb/ui-sdk";
import { applyEditingIntent } from "./editing-intents";
import type { EditingIntent } from "./editing-keymap";
import { commandsOf, runFromText } from "./slash-trigger";

/** What the keys act on: the text being edited, and its row where it is one's own. */
export interface Edited {
  readonly text: EditedText;
  readonly row: { readonly nodeId: string; readonly instanceKey: string } | null;
  /** The node menu's commands for the row: a key asks no other rule than they do. */
  readonly offered: ReadonlySet<string>;
  /** Whether the row, where it is one of the tree's, has a place to go that way. */
  readonly goes: (way: RowWay) => boolean;
}

/** How a key looks, wherever it is drawn. */
export interface KeyFace {
  readonly id: string;
  readonly label: string;
  readonly icon: ReactNode;
}

export interface TextKey extends KeyFace {
  readonly can: (edited: Edited) => boolean;
  readonly press: (edited: Edited) => void;
}

type Icon = ComponentType<IconProps>;

/** A key that does to the row what a key of the keyboard does. */
const onRow = (
  label: string,
  Glyph: Icon,
  can: TextKey["can"],
  intent: (nodeId: string, cursor: number) => EditingIntent,
): Omit<TextKey, "id"> => ({
  label,
  icon: <Glyph />,
  can: (edited) => edited.row !== null && can(edited),
  press: ({ text, row }) => {
    const el = text.element();
    if (row === null || el === null) return;
    applyEditingIntent(intent(row.nodeId, getCaretSerializedOffset(el)), el);
  },
});

/** A key that types what opens one of the text's triggers. */
const opening = (label: string, Glyph: Icon, opener: string): Omit<TextKey, "id"> => ({
  label,
  icon: <Glyph />,
  can: ({ text }) => text.opens(opener),
  press: ({ text }) => {
    const before = text.text.slice(0, getCaretSerializedOffset(text.element()));
    // Past a word, a space keeps it from being the word's own.
    text.type(before === "" || /\s$/u.test(before) ? opener : ` ${opener}`);
  },
});

const stepping = (label: string, Glyph: Icon, direction: "undo" | "redo"): Omit<TextKey, "id"> => ({
  label,
  icon: <Glyph />,
  can: ({ text }) => text.steps(direction),
  press: ({ text }) => text.step(direction),
});

/** kb's own keys, by what the stored order calls them (`text-keys-order.ts`). */
const OWN: Readonly<Record<string, Omit<TextKey, "id">>> = {
  outdent: onRow(
    "Outdent",
    TextOutdentIcon,
    ({ goes, offered }) => offered.has("outdent") && goes("out"),
    (nodeId, cursor) => ({ type: "outdent", nodeId, cursor }),
  ),
  indent: onRow(
    "Indent",
    TextIndentIcon,
    ({ goes, offered }) => offered.has("indent") && goes("in"),
    (nodeId, cursor) => ({ type: "indent", nodeId, cursor }),
  ),
  tag: opening("Add tag", HashIcon, "#"),
  link: opening("Link a node", BracketsSquareIcon, "[["),
  commands: {
    ...opening("Commands", LineVerticalIcon, "/"),
    // A stroke the icon set has only upright, leaning as the character does.
    icon: <LineVerticalIcon className="rotate-[24deg]" />,
  },
  undo: stepping("Undo", ArrowUUpLeftIcon, "undo"),
  redo: stepping("Redo", ArrowUUpRightIcon, "redo"),
  up: onRow(
    "Move up",
    ArrowUpIcon,
    ({ goes, offered }) => offered.has("indent") && goes("up"),
    (nodeId) => ({ type: "moveUp", nodeId }),
  ),
  down: onRow(
    "Move down",
    ArrowDownIcon,
    ({ goes, offered }) => offered.has("indent") && goes("down"),
    (nodeId) => ({ type: "moveDown", nodeId }),
  ),
  "toggle-check": onRow(
    "Check",
    CheckSquareIcon,
    ({ offered }) => offered.has("toggle-check"),
    (nodeId) => ({ type: "toggleCheck", nodeId }),
  ),
};

/** The node commands a key does already: kb's own under another id, and the row's last. */
const DOUBLED: ReadonlySet<string> = new Set(["add-tag", "outline.arrange-keys"]);

/** One of kb's own keys; undefined for a command's. */
export function ownKey(id: string): TextKey | undefined {
  const key = Object.hasOwn(OWN, id) ? OWN[id] : undefined;
  return key && { id, ...key };
}

/** The key a node command is. */
const commandKey = (command: NodeCommandListing): TextKey => ({
  id: command.id,
  label: command.label,
  icon: command.icon,
  can: ({ row, offered }) => row !== null && offered.has(command.id),
  press: ({ text, row }) => {
    if (row !== null)
      void runFromText(row.nodeId, command, getCaretSerializedOffset(text.element()));
  },
});

/** Every key there is, `listed` being every command of a row: `offered` names those it offers. */
export function everyKey(listed: readonly NodeCommandListing[]): {
  readonly keys: ReadonlyMap<string, TextKey>;
  readonly offered: ReadonlySet<string>;
} {
  const commands = listed.filter(({ id, takesQuery }) => !takesQuery && !DOUBLED.has(id));
  const keys = new Map(commands.map((command) => [command.id, commandKey(command)]));
  for (const id of Object.keys(OWN)) {
    const key = ownKey(id);
    if (key) keys.set(id, key);
  }
  const offered = commands.filter((command) => command.offered).map(({ id }) => id);
  return { keys, offered: new Set([...Object.keys(OWN), ...offered]) };
}

export function editedOf(text: EditedText): Edited {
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
