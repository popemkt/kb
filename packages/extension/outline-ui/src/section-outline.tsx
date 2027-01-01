/**
 * A section of a page that is another node's outline, drawn in place
 * (`NodeSection.outline`; DESIGN-UI.md → Node pages): its rows are edited as
 * the page's own are. It is an outline of its own to the keyboard, under a
 * host of its own (`sectionHostOf`), so a row never leaves it by a key.
 */
import { type ComponentType, useContext, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
  browserHost,
  OpenNodeContext,
  type PageWrites,
  pageTitleInstanceKey,
  type useNodeSections,
  useSchema,
  useSlotChain,
} from "@kb/ui-sdk";
import { type Draft, DraftLine } from "./draft-line";
import { createLastChild } from "./editing-writes";
import { FrameViewSlot } from "./frame-view-slot";
import { GhostRow } from "./ghost-row";
import { useIngestAt } from "./ingest";
import { useOutlineHost } from "./outline-host";
import { type SectionFieldsProps, SectionHost } from "./section-host";
import {
  onceOutlineAt,
  openFromHost,
  pageHostOf,
  sectionHostOf,
  setOutlineHost,
} from "./outline-hosts";
import { leaveOutlinePage, useOutlineNode, useOutlineStore } from "./outline.store";
import { RowTree } from "./row-tree";

const NO_DRAFT: Draft = { text: "", pasted: null };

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
  const [drafting, setDrafting] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const draft = useRef<Draft>(NO_DRAFT);
  const ingestAt = useIngestAt();
  /** Whether the keyboard is on the line: a person who went elsewhere stays there. */
  const isHeld = () =>
    input.current !== null && input.current.ownerDocument.activeElement === input.current;
  /** The row `row` is there, and goes on from the line. */
  const land = (row: string) => {
    const { markTransient, activateNode } = useOutlineStore.getState();
    const { text, pasted } = draft.current;
    const held = isHeld();
    markTransient(row);
    // One paint: the line goes as its row takes the caret.
    flushSync(() => {
      setDrafting(false);
      if (held) activateNode(row, 0, undefined, text || undefined);
    });
    if (held) {
      if (pasted)
        ingestAt(row, text).offer(pasted, (words) => {
          activateNode(row, "end", undefined, words);
          return true;
        });
      return;
    }
    // Left meanwhile: the row keeps all it was given as it came, and takes no caret back.
    const { writes, graph } = browserHost();
    const words = text + (pasted?.text ?? "");
    if (words) void writes.updateNodeContent(row, words);
    const files = pasted?.files ?? [];
    for (const file of files) void writes.attachFileToNode(row, file);
    if (!words && files.length === 0) graph.drop(row, []);
  };
  const add = async () => {
    if (elsewhere) return openFromHost(pageHostOf(host), rootId);
    if (make === null) return void createLastChild(rootId);
    draft.current = NO_DRAFT;
    // Now, in the press: a phone shows its keyboard only for that.
    flushSync(() => setDrafting(true));
    input.current?.focus({ preventScroll: true });
    const row = await browserHost().writes.together(async (writes) => {
      await make(writes);
      return writes.addMatchingNode({ parent: rootId, tags: [], props: [] });
    });
    if (row === null) setDrafting(false);
    else if (isHeld()) onceOutlineAt(host, rootId, () => land(row));
    else land(row);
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
      {drafting ? (
        <DraftLine
          input={input}
          label={hint}
          onDraft={(given) => {
            draft.current = { ...draft.current, ...given };
          }}
        />
      ) : (
        <GhostRow depth={0} label={hint} hint={hint} atRest onAdd={() => void add()} />
      )}
    </SectionHost.Provider>
  );
}
