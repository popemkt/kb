/**
 * The atlas family's shared package (DESIGN-UI.md → The atlas): its page's
 * view key, and the declaration and shared plugin both hosts load.
 */
export { ATLAS_PATH, type AtlasParams, atlasPath, AtlasView, matchAtlas, NOBODY } from "./view.ts";
export { atlasExtension, atlasPlugin } from "./extension.ts";
