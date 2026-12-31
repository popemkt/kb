import { familyTags } from "@kb/contracts";
import { OUTLINE_POINT_DEFINITIONS, outlineExtension, outlinePlugin } from "@kb/outline";
import { Effect } from "effect";

import { definePlugin } from "@kb/plugin";
import { ListFrameView } from "./frame-views";
import { OutlineSurface, PinnedSection, RecentSection } from "./surfaces";
import { findTagged } from "./query-steps";
import { VIEW_SETTINGS_STEPS } from "./view-settings-steps";
import { OutlineListView, OutlineSnippetView, OutlineView, DEFAULT_VIEW_CONFIG } from "@kb/views";
import { OutlineSnippet } from "./outline-snippet";
import {
  BrowserHostService,
  CommandPoint,
  FieldEditorService,
  PageEditorService,
  PaletteStepPoint,
  PageProjectionService,
  provideView,
  SidebarSectionPoint,
  ViewPoint,
} from "@kb/ui-sdk";
import { ListBulletsIcon } from "@phosphor-icons/react";
import { NodeField } from "./fields-section";
import { outlineValueKindsPlugin } from "./slot-kind";
import { outlineProjection, useOutlineStore } from "./outline.store";
import { OUTLINE_COMMANDS } from "./outline-commands";
import { OUTLINE_STEPS } from "./outline-steps";
import { RowPartPoint, type RowPart } from "./row-plan";
import type { OfferedPart } from "./installed-part";
import { layoutFields } from "./row-layout";
import { OUTLINE_ROW_PARTS } from "./row-parts";
import { IngestPoint, OUTLINE_INGESTS } from "./ingest";

const { filters } = DEFAULT_VIEW_CONFIG;

/**
 * The outline's views: its page, its list frame view — shown inline, under
 * the row of the frame whose children it lays out, and named for the
 * toolbar, the node menu and the picker, first
 * of the frame views offered — and its read-only snippet. The other frame
 * views are the collections family's (`@kb/collections-ui`).
 */
const OUTLINE_VIEWS = [
  // The outline at a node, opened at `/node/<id>`, scrolls as its home does.
  provideView(OutlineView, {
    placements: ["page"],
    sample: {},
    Component: OutlineSurface,
    frame: "scroll",
  }),
  provideView(OutlineListView, {
    placements: ["inline"],
    sample: { filters },
    Component: ListFrameView,
    picker: { order: 0, icon: ListBulletsIcon },
  }),
  provideView(OutlineSnippetView, {
    placements: ["inline"],
    sample: { root: "n.root-a", depth: 1, maxRows: 6 },
    Component: OutlineSnippet,
  }),
];

/**
 * The outline: its views, the Pinned sidebar section, its expand-all and
 * collapse-all commands, its node-palette steps (add a tag, a field, a
 * reference), and its editing and selection keys. It owns no route: the page's home (`/`, `/outline/<id>`) is core's
 * (`HomeView`), shown in the store's default view type, which the outline
 * provides, so while it is loaded the home is the outline at the page's zoom.
 *
 * It reaches the page through the host (its projection and editor read the
 * graph through it), so it injects `BrowserHostService` and applies after the
 * host. It is the outline family's page entry, so it loads the family's shared
 * plugin as a child: the outline views' keys reach the page kernel's catalog
 * from the family, as the server's do.
 */
export const outlineUiPlugin = definePlugin({
  name: outlineExtension.name,
  tags: familyTags(outlineExtension, "ui"),
  inject: [BrowserHostService],
  uses: [PaletteStepPoint.name],
  apply: (ctx) =>
    Effect.gen(function* () {
      const paletteSteps = yield* ctx.point(PaletteStepPoint);
      // Its rows' pastes and drops: a chain it declares, its own handlers first in it.
      const ingests = yield* ctx.declare(IngestPoint, OUTLINE_POINT_DEFINITIONS.ingest.spec);
      const rowParts = yield* ctx.declare<RowPart | OfferedPart>(
        RowPartPoint,
        OUTLINE_POINT_DEFINITIONS.rowPart.spec,
      );
      yield* Effect.all(
        [
          ctx.plugin(outlinePlugin()),
          // The kinds of its built-in field types, which its field editor draws.
          ctx.plugin(outlineValueKindsPlugin),
          // The page stands in the outline while this plugin is loaded: the
          // outline is its projection, which the graph store tells of each move
          // and the shell reads rows and reveals through, and its store is the
          // page's editor. Unloading leaves the page as a page move does (an
          // empty row it minted is pruned), and the shell then reads no
          // projection and no editor; the outline's own state stays where it
          // was. Loaded again, it follows the graph as a fresh load: the
          // expansion is read from storage again, and the focus and transient
          // rows start empty.
          ctx.provide(PageProjectionService, outlineProjection),
          ctx.provide(PageEditorService, useOutlineStore),
          // Its field row is the page's field editor, wherever a field is drawn.
          ctx.provide(FieldEditorService, NodeField),
          ...OUTLINE_VIEWS.map((view) => ctx.contribute(ViewPoint, view)),
          ctx.contribute(SidebarSectionPoint, {
            id: "pinned",
            value: { order: 100, Component: PinnedSection },
          }),
          ctx.contribute(SidebarSectionPoint, {
            id: "recent",
            value: { order: 105, Component: RecentSection },
          }),
          ...OUTLINE_COMMANDS.map((command) =>
            ctx.contribute(CommandPoint, { id: command.id, value: command }),
          ),
          ...[
            ...OUTLINE_STEPS,
            { id: "find-tagged", value: findTagged },
            ...VIEW_SETTINGS_STEPS,
          ].map((step) => ctx.contribute(paletteSteps, step)),
          ...OUTLINE_ROW_PARTS.map(({ id, value }) =>
            ctx.contribute(rowParts, {
              id,
              value: {
                ...value,
                address:
                  value.label +
                  " · " +
                  value.places.map((place) => layoutFields.places[place]).join(", "),
              },
            }),
          ),
          ...OUTLINE_INGESTS.map((handler) => ctx.contribute(ingests, handler)),
        ],
        { discard: true },
      );
    }),
});
