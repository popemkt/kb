/**
 * `@kb/outline-ui`: the outline family's browser half (DESIGN.md → Extension
 * families; DESIGN-UI.md → Outline): the outline page, its list frame view
 * and the frame host every frame view is shown in, its snippet, its sidebar
 * sections and node commands. It reaches the page only through
 * `@kb/ui-sdk`'s `BrowserHost`. The page loads its entry,
 * `outlineUiPlugin`, through `BROWSER_EXTENSIONS` under the family's declared
 * name, from the main bundle, while the server reports the family on (it is
 * optional and on by default).
 */
export { outlineUiPlugin } from "./plugin";

// The outline's parts the page's own tests drive (the outline page tests in
// `@kb/ui`, which run in the shell): its store and projection, its editor
// and rows, its frame views and their layout, and its value editors.
// GAP [[01M531QT1YPM9NTF6NKH9BP66S]]
export { backlinkRows } from "./backlinks";
export { longDateLabel, relativeDateLabel } from "./date-display";
export { createTransientNode, mergeWithPrevious } from "./editing-writes";
export { FieldsSection, FieldValueStack } from "./fields-section";
export { useOpenedFields, useRowFields } from "./fields-state";
export { FrameViewSlot } from "./frame-view-slot";
export { outlineFrameSubject } from "./outline-frame";
export { NodeBlock } from "./node-block";
export { NodeCommandPalette } from "./node-command-palette";
export { formatNumber, numberEditText } from "./number-format";
export { OutlineEditor } from "./outline-editor";
export { setOutlineHost } from "./outline-hosts";
export {
  initialOutlineState,
  outlineNodes,
  outlineProjection,
  outlineSource,
  type OutlineStateData,
  useOutlineNode,
  useOutlineStore,
} from "./outline.store";
export { notePick, recentPicks } from "./picker-recency";
export { QueryResultsSection } from "./query-results";
export { unlinkedMentionRows } from "./unlinked-mentions-model";
export { useNodeKeyDown } from "./use-node-keydown";
export { useSelectionKeymap } from "./use-selection-keymap";
export { ValueSlot } from "./value-slot";
export { fieldGlyphOf } from "./value-views";
export { outlineValueKindsPlugin, slotKindOf, useSlotKind, type SlotKind } from "./slot-kind";
export { frameFieldCandidates } from "./view-settings-fields";
export { ViewSettingsPopoverHost } from "./view-settings-popover";
export { FoldedCrumbs } from "./folded-crumbs";
export { ViewToolbar } from "./view-toolbar";
export { collectVisibleInstances } from "./visible-instances";
export { ZoomedRootHeader } from "./zoomed-root-header";
