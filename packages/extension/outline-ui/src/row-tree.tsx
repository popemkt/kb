/**
 * A page's rows, to the keyboard and to a screen reader: a tree with one Tab
 * stop (DESIGN-UI.md → Outline editor, "One Tab stop"). The stop is the row
 * the keyboard was last on, else the first; the arrows go between rows.
 */
import { useEffect, useRef, useState } from "react";
import { asElement } from "@kb/ui-sdk";
import { drawnAt } from "./drawn-at";
import { useOutlineStore } from "./outline.store";
import { InRowTree } from "./row-rest";
import { pressOnRow } from "./use-selection-keymap";

const ROW = "[data-node-row='true']";
/** The keys that go past a row: Tab, and those that say nothing by themselves. */
const PASSING: ReadonlySet<string> = new Set(["Tab", "Shift", "Control", "Alt", "Meta"]);

export function RowTree({
  label,
  empty,
  children,
}: {
  /** The name of the page whose rows these are. */
  readonly label: string;
  /** It has no row to stop at. */
  readonly empty: boolean;
  readonly children: React.ReactNode;
}) {
  const tree = useRef<HTMLDivElement>(null);
  const [within, setWithin] = useState(false);
  // Heard on the page and not as a blur here: a row that goes says none.
  useEffect(() => {
    const el = tree.current;
    if (!within || el === null) return undefined;
    const elsewhere = (e: FocusEvent) => {
      if (!el.contains(asElement(e.target) ?? null)) setWithin(false);
    };
    el.ownerDocument.addEventListener("focusin", elsewhere);
    return () => el.ownerDocument.removeEventListener("focusin", elsewhere);
  }, [within]);

  const onFocus = (e: React.FocusEvent<HTMLDivElement>): void => {
    setWithin(true);
    const row = asElement(e.target)?.closest("[data-node-block]");
    const key = row?.getAttribute("data-instance-key") ?? null;
    if (key !== null) useOutlineStore.getState().restAt(key);
  };

  /** Tab reached the rows: the one the keyboard was last on takes it. */
  const enter = (): void => {
    const el = tree.current;
    if (el === null) return;
    const { restingKey } = useOutlineStore.getState();
    const rested = restingKey === null ? null : drawnAt(restingKey, el);
    (rested ?? el.querySelector<HTMLElement>(ROW))?.focus();
  };

  // A row Tab arrived at is not selected yet. The first key pressed on it is
  // for it, as a selected row's is: it is selected, and the key acts on it.
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    const row = asElement(e.target);
    if (e.defaultPrevented || PASSING.has(e.key) || row?.matches(ROW) !== true) return;
    const instanceKey = row.getAttribute("data-instance-key");
    const nodeId = row.getAttribute("data-node-id");
    const { selectedInstanceKey, selectNode } = useOutlineStore.getState();
    if (nodeId === null || instanceKey === null || selectedInstanceKey === instanceKey) return;
    selectNode(nodeId, instanceKey);
    if (pressOnRow(e.nativeEvent, { nodeId, instanceKey })) e.stopPropagation();
  };

  return (
    <>
      {/* The stop itself, before the rows and not around them: a press between
          two rows is the page's, and moves no row into view. */}
      {empty ? null : (
        <span className="sr-only" data-row-stop="true" tabIndex={within ? -1 : 0} onFocus={enter} />
      )}
      <div
        ref={tree}
        role={empty ? undefined : "tree"}
        aria-label={empty ? undefined : label}
        onFocus={onFocus}
        onKeyDownCapture={onKeyDown}
      >
        <InRowTree.Provider value>{children}</InRowTree.Provider>
      </div>
    </>
  );
}
