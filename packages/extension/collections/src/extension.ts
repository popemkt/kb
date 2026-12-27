/**
 * The collections family's declaration and its shared plugin (DESIGN.md →
 * Extension families). A collection view lays a frame's rows out as a node
 * set (a table, a board, cards, a list with detail, a calendar) inside the outline, which hosts the frame
 * and edits its rows. The family is optional and on by default: switched
 * off, a frame whose view node names one of its views shows that it cannot
 * be shown here, and its view nodes stay. Both hosts' entries are
 * {@link collectionsPlugin}: the server's directly, the page's as a child of
 * `@kb/collections-ui`'s entry.
 */
import { declarationPlugin, defineExtension, viewDef } from "@kb/contracts";
import type { Plugin } from "@kb/plugin";
import { extensionNodeId, SYSTEM_IDS, viewOptionId, type KbNode, type NodeId } from "@kb/model";
import {
  CollectionBoardView,
  CollectionCalendarView,
  CollectionCardsView,
  CollectionDetailView,
  CollectionTableView,
} from "./view.ts";

/**
 * The view node Trash opens in (DESIGN.md → Removal): a table of what went
 * there, with where each was, since when and who refers to it. It is outside
 * the reserved `sys.` ids, as a seeded graph is, so a person sorts it, sizes
 * its columns and turns it into another view as any view of their own. It has
 * no text, so it is named by what it is.
 */
const TRASH_VIEW: NodeId = `view.${SYSTEM_IDS.trash}`;

const trashView = (at: string): KbNode => ({
  id: TRASH_VIEW,
  text: "",
  props: {
    [SYSTEM_IDS.viewField]: [{ t: "ref", v: viewOptionId(CollectionTableView.id) }],
    [SYSTEM_IDS.viewDisplayField]: [
      SYSTEM_IDS.trashFromField,
      SYSTEM_IDS.trashAtField,
      SYSTEM_IDS.nodeReferrersField,
    ].map((v) => ({ t: "ref", v })),
  },
  children: [],
  createdAt: at,
  updatedAt: at,
});

export const collectionsExtension = defineExtension({
  name: "collections",
  label: "Collections",
  manifest: {
    description:
      "Table, board, card, list-with-detail and calendar views of a node's children, inside the outline.",
  },
  tags: ["collections"],
  optional: { byDefault: "on" },
  views: [
    viewDef(CollectionTableView),
    viewDef(CollectionBoardView),
    viewDef(CollectionCardsView),
    viewDef(CollectionDetailView),
    viewDef(CollectionCalendarView),
  ],
  seed: (at) => [trashView(at)],
  // The family's own to find, so the outline's home and the Views list do not show it.
  files: { [extensionNodeId("collections")]: [TRASH_VIEW] },
  nodeViews: { [SYSTEM_IDS.trash]: TRASH_VIEW },
});

/** The collections family's shared plugin: its declaration's views, on either host. */
export function collectionsPlugin(): Plugin {
  return declarationPlugin(collectionsExtension);
}
