/**
 * `/` in a row's text (DESIGN-UI.md → Triggers in the text): the node
 * menu's commands for the row, as the node palette lists them, run from the
 * text. The list is the host's (`BrowserHost.nodeCommands`), the one query
 * over the command registry, so `/` offers what ⌘K offers, each led by its
 * icon as there, and nothing else.
 */
import {
  browserHost,
  type CommandTarget,
  keepEditing,
  type NodeCommandListing,
  type PaletteSurface,
  pickerRows,
  type TextTrigger,
} from "@kb/ui-sdk";
import { commandGlyph } from "./command-glyph";

/**
 * The palette a command picked from the text runs from. There is no list to
 * close; a step opens in the node palette, on the row being edited.
 */
const FROM_TEXT: PaletteSurface = {
  close: () => {},
  openStep: (step) => browserHost().setNodePaletteOpen(true, step),
};

/** The node menu of row `nodeId`, in its order; with `every`, also what it does not offer now. */
export function commandsOf(nodeId: string, every?: "every"): readonly NodeCommandListing[] {
  const target: CommandTarget = { nodeId, frameId: nodeId, nodeIds: [nodeId] };
  return browserHost().nodeCommands(target, FROM_TEXT, every);
}

/** Run `command` about row `nodeId` as one write, the row still edited after it, at `caret`. */
export async function runFromText(
  nodeId: string,
  command: NodeCommandListing,
  caret: number,
): Promise<void> {
  await browserHost().writes.together((writes) => command.run(writes));
  keepEditing(nodeId, caret);
}

/**
 * `/` in the text of row `row.nodeId` (its text node `row.textNodeId`'s),
 * drawn at `instanceKey`, opening where `open` says: the row's commands,
 * matched by their labels. A pick consumes what was typed for it: `/` and
 * the query go from the text as typing takes text away, then the command
 * runs about the row through the page's write path (`PageWrites.together`),
 * so what it writes, once it answers, is one undo step, and its undo leaves
 * the text as the pick left it. The row is still edited after it, where `/`
 * was (`keepEditing`).
 */
export function slashTrigger(
  row: { readonly nodeId: string; readonly textNodeId: string },
  instanceKey: string | undefined,
  open: TextTrigger["open"],
): TextTrigger {
  return {
    id: "command",
    open,
    rows: (query) =>
      pickerRows(
        commandsOf(row.nodeId).map(({ id, label, icon }) => ({
          id,
          label,
          glyph: commandGlyph(icon),
        })),
        { query },
      ),
    pick: (picked, typed) => {
      const command = commandsOf(row.nodeId).find(({ id }) => id === picked.id);
      if (command === undefined) return null;
      return {
        consume: async () => {
          const host = browserHost();
          const text = host.node(row.textNodeId)?.text ?? "";
          const left = text.slice(0, typed.start) + text.slice(typed.end);
          await host.writes.updateNodeContent(row.textNodeId, left);
          // The editor takes the text as written, the caret where `/` was.
          host.activateNode(row.nodeId, typed.start, instanceKey);
          await runFromText(row.nodeId, command, typed.start);
        },
      };
    },
  };
}
