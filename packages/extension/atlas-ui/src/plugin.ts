import { Effect } from "effect";
import { lazy } from "react";
import { MapTrifoldIcon } from "@phosphor-icons/react";
import { ATLAS_PATH, AtlasView, atlasExtension, atlasPlugin } from "@kb/atlas";
import { familyTags } from "@kb/contracts";
import { definePlugin } from "@kb/plugin";
import {
  BrowserHostService,
  DockPoint,
  provideRoute,
  provideView,
  RoutePoint,
  SidebarSectionPoint,
  ViewPoint,
} from "@kb/ui-sdk";
import { AtlasSection } from "./atlas-section";

const AtlasPage = lazy(() => import("./atlas-page"));
const AtlasDock = lazy(() => import("./atlas-dock"));

/**
 * The atlas: a page that shows every point on a live copy of the app, and a
 * dock that marks them on the page you are on. It reads the kernels and the
 * marks the page's own components carry, and is itself only contributions,
 * so it stands on its own map like any other plugin.
 */
export const atlasUiPlugin = definePlugin({
  name: atlasExtension.name,
  tags: familyTags(atlasExtension, "ui"),
  inject: [BrowserHostService],
  apply: (ctx) =>
    Effect.all(
      [
        ctx.plugin(atlasPlugin()),
        ctx.contribute(
          ViewPoint,
          provideView(AtlasView, { placements: ["page"], sample: {}, Component: AtlasPage }),
        ),
        ctx.contribute(
          RoutePoint,
          provideRoute({
            view: AtlasView,
            match: (path) => (path === ATLAS_PATH || path === `${ATLAS_PATH}/` ? {} : null),
            entry: ATLAS_PATH,
            frame: () => "full",
            pendingTitle: () => "Opening the atlas…",
          }),
        ),
        ctx.contribute(SidebarSectionPoint, {
          id: "section",
          value: { order: 42, Component: AtlasSection },
        }),
        ctx.contribute(DockPoint, {
          id: "marks",
          value: {
            order: 90,
            label: "Atlas: what can be added here",
            icon: MapTrifoldIcon,
            Component: AtlasDock,
          },
        }),
      ],
      { discard: true },
    ),
});
