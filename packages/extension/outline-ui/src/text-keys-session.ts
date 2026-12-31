import { firstStr } from "@kb/model";
import { OUTLINE_IDS } from "@kb/outline";
import { asInstance, browserHost, getCaretSerializedOffset, type SchemaIndex } from "@kb/ui-sdk";
import { useOutlineStore } from "./outline.store";
import { familyId } from "./row-layout";
import { commandsOf } from "./slash-trigger";
import { useArrangingKeys } from "./text-keys-arranging";
import { keysIn, storedKeys } from "./text-keys-order";
import { arriveAt, slotsIn, whenDrawn } from "./value-slot-nav";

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

/** The way back to the text being written, where it is now and its caret; null while none is. */
function wayBack(): (() => void) | null {
  const text = asInstance(document.activeElement, HTMLElement);
  const caret = getCaretSerializedOffset(text);
  const slot = text?.isContentEditable === true ? text.closest("[data-value-slot]") : null;
  if (slot) {
    const stack = slot.closest("[data-field-values]");
    const emptied = text?.textContent.trim() === "";
    const before = new Set(stack && slotsIn(stack));
    let own: Element = slot;
    // What was typed is kept first: it is the page's write, and no step of the editor's Undo.
    text?.blur();
    // A value that was changed is drawn anew as it is saved, and is that one from then on. One
    // that was emptied is not: what is drawn next is somebody else's.
    if (stack && !emptied)
      whenDrawn(
        () => slotsIn(stack).find((one) => !before.has(one)) ?? null,
        stack,
        (drawn) => {
          if (!own.isConnected) own = drawn;
        },
      );
    return () => {
      if (own.isConnected || stack === null) return arriveAt(own, "edit", caret);
      // One that was emptied, or became another of the field's, is gone.
      const last = slotsIn(stack).at(-1);
      if (last) arriveAt(last, emptied ? "add" : "rest");
    };
  }
  const { activeNodeId, activeInstanceKey } = useOutlineStore.getState();
  if (activeNodeId === null) return null;
  return () =>
    browserHost().activateNode(activeNodeId, caret, activeInstanceKey ?? undefined, "restore");
}

/** Open the row of keys up to be arranged, in place of the keyboard. */
export function arrangeKeys(): void {
  const { writes } = browserHost();
  if (useArrangingKeys.getState() || writes.inEdit()) return;
  const was = whereIn(document.querySelector("[data-text-keys]"));
  const back = wayBack();
  useArrangingKeys.setState({
    commands: commandsOf(useOutlineStore.getState().activeNodeId ?? familyId, "every"),
    edit: writes.beginEdit(),
    was,
    back,
  });
}

/** Put the row together again; `resume` writing where it was. */
export function endArrangingKeys(resume: boolean): void {
  const session = useArrangingKeys.getState();
  if (!session) return;
  session.edit.close();
  useArrangingKeys.setState(null);
  if (resume) session.back?.();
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
