/**
 * Trash on the page (DESIGN-UI.md → Trash): the question before anything in
 * it is deleted for good. What it draws loads when it is asked, so a page that
 * asks nothing carries none of it.
 */
import { Effect } from "effect";
import { coreExtension } from "@kb/operations";
import { familyTags } from "@kb/contracts";
import { definePlugin } from "@kb/plugin";
import { ActionReviewPoint, OverlayPoint } from "@kb/ui-sdk";
import { PurgeAsked } from "./purge-asked";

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
        ctx.contribute(OverlayPoint, {
          id: "purge",
          value: { order: 60, Component: PurgeAsked },
        }),
      ],
      { discard: true },
    ),
});
