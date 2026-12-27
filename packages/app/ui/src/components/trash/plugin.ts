/**
 * Trash on the page (DESIGN-UI.md → Trash): its row in the sidebar, and the
 * question before anything in it is deleted for good. What the question draws
 * loads when it is asked, so a page that asks nothing carries none of it.
 */
import { Effect } from "effect";
import { coreExtension } from "@kb/operations";
import { familyTags } from "@kb/contracts";
import { definePlugin } from "@kb/plugin";
import { ActionReviewPoint, OverlayPoint, SidebarSectionPoint } from "@kb/ui-sdk";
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
          value: { order: 60, Component: TrashSection },
        }),
        ctx.contribute(OverlayPoint, {
          id: "purge",
          value: { order: 60, Component: PurgeAsked },
        }),
      ],
      { discard: true },
    ),
});
