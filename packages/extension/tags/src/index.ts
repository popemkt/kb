import { TAG_IDS } from "./ids.ts";
import { onTagged } from "./behaviour.ts";
import {
  ActionPoint,
  defineExtension,
  declarationPlugin,
  extensionNamespace,
  familyTags,
  provideAction,
} from "@kb/contracts";
import { definePlugin } from "@kb/plugin";
import { Effect } from "effect";
import { templateActions } from "./actions.ts";
import { seededField, SYSTEM_IDS } from "@kb/model";

export { TAG_IDS } from "./ids.ts";
export { pageId as templatePageId, templateOwner } from "./template.ts";
export { loadPlans, templatePreview as TemplateChanges, templateActions } from "./actions.ts";

export const tagsExtension = defineExtension({
  name: "tags",
  label: "Tags",
  manifest: {
    description:
      "Supply rows and defaults from tag templates, give new rows their parent’s child tags and fill fields from ancestors.",
  },
  tags: ["core"],
  required: "The same edit must give a row the same tags and values on every device.",
  graph: {
    onTagged,
    unlisted: [TAG_IDS.templates],
    settingsAfter: {
      [TAG_IDS.tagChildTagField]: SYSTEM_IDS.extendsField,
      [TAG_IDS.fillFromField]: SYSTEM_IDS.pinnedField,
    },
  },
  seed: (at) => [
    {
      id: TAG_IDS.templates,
      text: "Templates",
      props: {},
      children: [],
      createdAt: at,
      updatedAt: at,
    },
    seededField(TAG_IDS.applied, "template rows", "text", at, { show: "never" }),
    seededField(TAG_IDS.copy, "template source", "text", at, { show: "never", one: true }),
    seededField(TAG_IDS.tagChildTagField, "child tag", "ref", at, {
      props: {
        [SYSTEM_IDS.configuresField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
        [SYSTEM_IDS.targetTagField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
      },
    }),
    seededField(TAG_IDS.fillFromField, "fill from", "ref", at, {
      one: true,
      props: {
        [SYSTEM_IDS.configuresField]: [{ t: "ref", v: SYSTEM_IDS.field }],
        [SYSTEM_IDS.targetTagField]: [{ t: "ref", v: SYSTEM_IDS.field }],
      },
    }),
  ],
});

export const tagsPlugin = definePlugin({
  name: tagsExtension.name,
  tags: familyTags(tagsExtension),
  namespace: extensionNamespace(tagsExtension.name),
  apply: (ctx) =>
    Effect.all(
      [
        ...templateActions.map((action) => ctx.contribute(ActionPoint, provideAction(action))),
        ctx.plugin(declarationPlugin(tagsExtension)),
      ],
      { discard: true },
    ),
});
