import { NoParams, viewKey } from "@kb/views";

/** Where the atlas is opened. */
export const ATLAS_PATH = "/atlas";

/** Every place a plugin can add to this kb, read from what is running. */
export const AtlasView = viewKey(
  "atlas.page",
  "Atlas",
  NoParams.annotate({
    description: "Every place a plugin can add to this kb. It reads no settings.",
  }),
);
