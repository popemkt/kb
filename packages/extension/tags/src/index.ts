import { TAG_IDS } from "./ids.ts";
import { onTagged } from "./behaviour.ts";
import { defineExtension, declarationPlugin } from "@kb/contracts";
import { seededField, SYSTEM_IDS } from "@kb/model";

export const tagsExtension = defineExtension({
  name: "tags",
  label: "Tags",
  manifest: {
    description: "Give a new row its parent's child tags and fill fields from its ancestors.",
  },
  tags: ["core"],
  required: "The same edit must give a row the same tags and values on every device.",
  graph: {
    onTagged,
    settingsAfter: {
      [TAG_IDS.tagChildTagField]: SYSTEM_IDS.extendsField,
      [TAG_IDS.fillFromField]: SYSTEM_IDS.pinnedField,
    },
  },
  seed: (at) => [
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

export const tagsPlugin = declarationPlugin(tagsExtension);
