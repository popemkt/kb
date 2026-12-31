import { firstStr } from "@kb/model";
import { OUTLINE_IDS } from "@kb/outline";
import { asInstance, browserHost, getCaretSerializedOffset, type SchemaIndex } from "@kb/ui-sdk";
import { useOutlineStore } from "./outline.store";
import { familyId } from "./row-layout";
import { commandsOf } from "./slash-trigger";
import { useArrangingKeys } from "./text-keys-arranging";
import { keysIn, storedKeys } from "./text-keys-order";

/** The keys as stored, or kb's own. */
export const keysOf = ({ get }: Pick<SchemaIndex, "get">): readonly string[] =>
  keysIn(firstStr(OUTLINE_IDS.keysField)(get(familyId)?.props ?? {}) ?? null);

/** Where everything with a name to glide by stands in `root`. */
export function whereIn(root: ParentNode | null): Map<string, DOMRect> {
  const found = new Map<string, DOMRect>();
  for (const el of root?.querySelectorAll<HTMLElement>("[data-key-name]") ?? [])
    found.set(el.dataset.keyName ?? "", el.getBoundingClientRect());
  return found;
}

/** Open the row of keys up to be arranged, in place of the keyboard. */
export function arrangeKeys(): void {
  const { writes } = browserHost();
  if (useArrangingKeys.getState() || writes.inEdit()) return;
  const { activeNodeId, activeInstanceKey } = useOutlineStore.getState();
  const text = asInstance(document.activeElement, HTMLElement);
  useArrangingKeys.setState({
    commands: commandsOf(activeNodeId ?? familyId, "every"),
    edit: writes.beginEdit(),
    was: whereIn(document.querySelector("[data-text-keys]")),
    back:
      activeNodeId === null
        ? null
        : {
            nodeId: activeNodeId,
            instanceKey: activeInstanceKey ?? undefined,
            caret: getCaretSerializedOffset(text),
          },
  });
}

/** Put the row together again; `resume` writing where it was. */
export function endArrangingKeys(resume: boolean): void {
  const session = useArrangingKeys.getState();
  if (!session) return;
  session.edit.close();
  useArrangingKeys.setState(null);
  if (!resume || session.back === null) return;
  const { nodeId, caret, instanceKey } = session.back;
  browserHost().activateNode(nodeId, caret, instanceKey, "restore");
}

/** Keep `keys`, one step of the editor's own Undo; null for kb's own again. */
export function writeKeys(keys: readonly string[] | null): Promise<unknown> | undefined {
  return useArrangingKeys
    .getState()
    ?.edit.writes.replaceField(
      familyId,
      OUTLINE_IDS.keysField,
      keys === null ? [] : [{ t: "str", v: storedKeys(keys) }],
    );
}
