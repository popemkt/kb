/**
 * The outline family's shared package (DESIGN.md → Extension families): its
 * declaration and the shared plugin both hosts build their entries from.
 * The browser half is `@kb/outline-ui`.
 */
export { outlineExtension, outlinePlugin } from "./extension.ts";
export { COPY_FORMAT_OPTIONS, OUTLINE_IDS } from "./ids.ts";
export { copyChoiceOf, copyChoiceValues, showsChildCounts } from "./settings.ts";

export {
  EDITING_CONTEXT,
  EDITING_CONTEXT_ID,
  EDITING_BINDINGS,
  SELECTION_CONTEXT,
  SELECTION_CONTEXT_ID,
  SELECTION_BINDINGS,
} from "./keyboard.ts";
export { OUTLINE_POINT_DEFINITIONS } from "./point-definitions.ts";
