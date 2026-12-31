import { Effect } from "effect";
import { familyTags } from "@kb/contracts";
import { SYSTEM_IDS } from "@kb/model";
import { definePlugin } from "@kb/plugin";
import { tagsExtension, tagsPlugin, templateOwner } from "@kb/tags";
import {
  BrowserHostService,
  CommandPoint,
  NodeSectionPoint,
  OverlayPoint,
  PaletteStepPoint,
} from "@kb/ui-sdk";
import { commands, chooseTemplate } from "./template";
import { PreviewDialog, TemplateSection } from "./section";

export const tagsUiPlugin = definePlugin({
  name: tagsExtension.name,
  tags: familyTags(tagsExtension, "ui"),
  inject: [BrowserHostService],
  uses: [PaletteStepPoint.name],
  apply: (ctx) =>
    Effect.gen(function* () {
      const palette = yield* ctx.point(PaletteStepPoint);
      yield* ctx.plugin(tagsPlugin);
      yield* ctx.contribute(NodeSectionPoint, {
        id: "template",
        value: {
          tags: [SYSTEM_IDS.tag],
          order: 20,
          title: "Template",
          pageOwner: templateOwner,
          Component: TemplateSection,
        },
      });
      yield* ctx.contribute(OverlayPoint, {
        id: "template-preview",
        value: { order: 30, Component: PreviewDialog },
      });
      yield* ctx.contribute(palette, { id: "choose-template", value: chooseTemplate });
      for (const command of commands)
        yield* ctx.contribute(CommandPoint, { id: command.id, value: command });
    }),
});
