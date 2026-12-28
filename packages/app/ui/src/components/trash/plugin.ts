/**
 * Trash on the page (DESIGN-UI.md → Trash): the ways to it, its row in the
 * sidebar and its command, and the question before anything in it is deleted
 * for good. What the question draws loads when it is asked, so a page that
 * asks nothing carries none of it.
 */
import { Effect } from "effect";
import { coreExtension } from "@kb/operations";
import { familyTags } from "@kb/contracts";
import { SYSTEM_IDS } from "@kb/model";
import { definePlugin } from "@kb/plugin";
import { ActionReviewPoint, CommandPoint, OverlayPoint, SidebarSectionPoint } from "@kb/ui-sdk";
import { goToTrashCommand } from "./go-to-trash";
import { PurgeAsked } from "./purge-asked";
import { TrashSection } from "./trash-section";

export const trashUiPlugin = definePlugin({
  name: "trash",
  tags: familyTags(coreExtension, "ui"),
  apply: (ctx) =>
    Effect.all(
      [
        ctx.contribute(ActionReviewPoint, {
          id: "node.purge",
          value: {
            action: "node.purge",
            read: (invocation) =>
              import("./purge-review").then(({ readPurge }) => readPurge(invocation)),
          },
        }),
        // The last of the page's own places, before the lists a person's use makes.
        ctx.contribute(SidebarSectionPoint, {
          id: "section",
          value: { order: 60, Component: TrashSection, node: SYSTEM_IDS.trash },
        }),
        ctx.contribute(CommandPoint, { id: goToTrashCommand.id, value: goToTrashCommand }),
        ctx.contribute(OverlayPoint, {
          id: "purge",
          value: { order: 60, Component: PurgeAsked },
        }),
      ],
      { discard: true },
    ),
});
