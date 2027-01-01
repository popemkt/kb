/**
 * A section of a page that is another node's outline, drawn in place
 * (`NodeSection.outline`; DESIGN-UI.md → Node pages): its rows are edited as
 * the page's own are. It is an outline of its own to the keyboard, under a
 * host of its own (`sectionHostOf`), so a row never leaves it by a key.
 */
import { type ComponentType, useContext, useEffect, useMemo, useRef } from "react";
import {
  browserHost,
  OpenNodeContext,
  type PageWrites,
  pageTitleInstanceKey,
  type useNodeSections,
  useSchema,
  useSlotChain,
} from "@kb/ui-sdk";
import { createLastChild } from "./editing-writes";
import { FrameViewSlot } from "./frame-view-slot";
import { GhostRow } from "./ghost-row";
import { useOutlineHost } from "./outline-host";
import { type SectionFieldsProps, SectionHost } from "./section-host";
import {
  onceOutlineAt,
  openFromHost,
  pageHostOf,
  sectionHostOf,
  setOutlineHost,
} from "./outline-hosts";
import { holdTyping } from "./hold-typing";
import { leaveOutlinePage, useOutlineNode, useOutlineStore } from "./outline.store";
import { RowTree } from "./row-tree";

type ShownSection = ReturnType<typeof useNodeSections>[number];

export default function SectionOutline({
  nodeId,
  section: { id, title, outline, pageOwner },
  Fields,
}: {
  readonly nodeId: string;
  readonly section: ShownSection & { readonly outline: NonNullable<ShownSection["outline"]> };
  /** What stands over the rows. */
  readonly Fields?: ComponentType<SectionFieldsProps> | undefined;
}) {
  const rootId = outline.root(nodeId);
  const root = useOutlineNode(rootId);
  const kept = useSchema().get(rootId);
  /** It is made, and where it belongs: one deleted into Trash is not. */
  const made = kept !== undefined && pageOwner?.(rootId, kept.parentId) === nodeId;
  const there = made && root !== undefined;
  const host = sectionHostOf(useOutlineHost(), id);
  const chain = useSlotChain();
  const open = useContext(OpenNodeContext);
  useEffect(() => {
    if (!there) return undefined;
    setOutlineHost(host, { root: rootId, chain, open });
    return () => {
      leaveOutlinePage(host, rootId);
      setOutlineHost(host, null);
    };
  }, [there, host, rootId, chain, open]);

  // A page that shows a part of the graph may leave the rows out: they open on their own page.
  const elsewhere = made && !there;
  const hint = elsewhere ? `Open ${title.toLowerCase()}` : outline.hint;
  const make = useMemo(
    () => (there || elsewhere ? null : (writes: PageWrites) => outline.make(nodeId, writes)),
    [there, elsewhere, outline, nodeId],
  );
  const making = useRef(false);
  const add = async () => {
    if (elsewhere) return openFromHost(pageHostOf(host), rootId);
    if (make === null) return void createLastChild(rootId);
    if (making.current) return;
    making.current = true;
    // What is typed before the row is there is for it, not for the row edited until now.
    const typed = holdTyping();
    try {
      const row = await browserHost().writes.together(async (writes) => {
        await make(writes);
        return writes.addMatchingNode({ parent: rootId, tags: [], props: [] });
      });
      if (row === null) return;
      const { markTransient, activateNode } = useOutlineStore.getState();
      markTransient(row);
      onceOutlineAt(host, rootId, () =>
        activateNode(row, 0, undefined, typed.release() || undefined),
      );
    } finally {
      making.current = false;
      typed.release();
    }
  };

  const holder = useMemo(
    () => ({ id: rootId, instanceKey: pageTitleInstanceKey(rootId, host), make }),
    [rootId, host, make],
  );

  return (
    <SectionHost.Provider value={host}>
      {Fields && <Fields nodeId={nodeId} holder={holder} />}
      {there && (
        <RowTree label={title} empty={root.children.length === 0}>
          <FrameViewSlot frameId={rootId} depth={0} />
        </RowTree>
      )}
      <GhostRow depth={0} label={hint} hint={hint} atRest onAdd={() => void add()} />
    </SectionHost.Provider>
  );
}
