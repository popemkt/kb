/**
 * `@kb/ui-sdk`: the host API a browser plugin builds against (DESIGN-UI.md →
 * Extension UI halves). A family's UI half imports this package and nothing
 * else of the shell. The shell builds on it too, so each piece below has one
 * home.
 *
 * It holds the UI points and the command point, the primitives, the page's
 * pure helpers, and the graph's shapes as the page holds them. The shell's
 * state (stores, writes, the invoke path) is reached only through
 * `BrowserHost`, which the shell provides; this package never imports a
 * store, and the hooks below are built over the host once.
 */

// The host, and the hooks built over it. A sandbox frame's run and handle are
// what the host's sandbox bridge takes and gives.
export {
  useAppearance,
  useDebugFieldIds,
  useDebugFields,
  useViewToolbarChosen,
  useFollow,
  useFrameView,
  useFrameViews,
  useGeneration,
  useGraphRead,
  useAnswered,
  useAnsweredPart,
  useAnswers,
  useReplicaQueries,
  useIsActive,
  useIsOpen,
  useIsSelected,
  useNode,
  useNodePaletteOpen,
  useNodes,
  useNodeTextBinding,
  useOpenNode,
  usePageActivity,
  usePageGraph,
  usePaneFocused,
  usePaneScreen,
  usePrefs,
  useQueryRows,
  useRefLook,
  useSchema,
  useWireNodes,
} from "./hooks";

export {
  browserHost,
  nodeArrived,
  type BrowserHost,
  BrowserHostService,
  followToPage,
  keepEditing,
} from "./host";
// What a repository extension's page half reads, draws and calls (`kb-ext-sdk/page`).
export {
  invokeAction,
  NodeTags,
  type NodeTagsProps,
  type PageNode,
  useActionAvailable,
  usePageNode,
  useQuery,
} from "./page-half";
export type { HostedFrame, SandboxEvents, SandboxPorts, SandboxRun } from "./sandbox";
// Running sandboxed code the one way: its trust, its ports and the calls
// waiting on a person, its frame, and the card a person answers them on.
export { useSandboxPorts, useSandboxTrust, type SandboxTrust } from "./sandbox-run";
export { SandboxFrame } from "./components/sandbox-frame";
export { ActionReviewDialog } from "./components/action-review-dialog";
export { ActionApproval } from "./components/action-approval";
export { AddLine, AddRow } from "./components/add-row";
export { CheckMark } from "./components/check-mark";
export { Checkbox } from "./components/checkbox";
export { ActionReviewPoint, type ApprovalView } from "./lib/action-review";
export { SandboxApprovalCard } from "./components/sandbox-approval-card";
// A view's scripts: its event channel, and the host the family that keeps
// scripts provides.
export {
  ScriptHostService,
  createViewLayout,
  createViewEvents,
  type ScriptHostProps,
  type ViewLayout,
  type ScreenRegion,
} from "./view-scripts";
export { ViewScripts } from "./components/view-scripts";

// The UI points: routes, views, sidebar sections, docks, node commands and
// palette steps, and the slot one view embeds another through.
export {
  asOneWrite,
  type Command,
  type CommandContext,
  CommandPoint,
  type CommandTarget,
  nodeAction,
  type NodeCommand,
  type NodeCommandListing,
  NODE_MENU_GROUPS,
  nodeMenu,
  type OutlineCommandApi,
  type PaletteStep,
  PaletteStepPoint,
  paletteStepsPlugin,
  type PaletteSurface,
} from "./lib/command-point";
export { PICKED } from "./lib/action-call";
export { provideCommand, providePaletteStep } from "./lib/command-forms";

export {
  currentContributions,
  currentView,
  currentService,
  Refused,
  pointReader,
  providedFrameViews,
  pageFootprint,
  PAGE_FAMILY_KERNEL,
  subscribeUiKernel,
  syncUiPlugins,
  uiKernelReader,
  useContributions,
  configureUiRoles,
  replacementApproved,
  BACKDROP_BUDGETS,
  type BackdropBudget,
} from "./lib/plugins.ts";
export {
  familyViews,
  findView,
  type Placement,
  type ProvidedView,
  provideView,
  ViewPoint,
  type Drawn,
  type RowSubject,
  type ViewProps,
} from "./lib/view-point.ts";
export {
  type MatchedRoute,
  matchRoute,
  pageFrameOf,
  paramsOf,
  provideRoute,
  type ResolvedRoute,
  RoutePoint,
  useRoute,
} from "./lib/route-point.ts";
export {
  CONTRIBUTION_MARK_SELECTOR,
  contributionMark,
  contributionsMarkedOn,
  type MarkedContribution,
  POINT_MARK_SELECTOR,
  pointMark,
  pointsMarkedOn,
} from "./lib/point-mark";
export { type Dock, DockPoint, OverlayPoint, SidebarSectionPoint } from "./lib/shell-points.ts";
export { type PageActivity, type PageEvents, QUIET_ACTIVITY } from "./lib/page-activity.ts";
export { chosenDeclared, provideDeclared } from "./lib/declared.ts";

export {
  type FamilyView,
  MAX_VIEW_DEPTH,
  type SlotChain,
  slotLink,
  slotRenders,
} from "./lib/view-key";
export { useSlotChain } from "./components/slot-chain";
export { usePageCatalog } from "./lib/page-catalog";
export { DefaultViewSlot } from "./components/default-view";
export { ViewSlot } from "./components/view-slot";

export { HoldStill } from "./components/hold-still";
export { deferred, lazy } from "./components/deferred";
export { LazyPart } from "./components/lazy-part";

// The primitives.
export { Bullet, BulletMark } from "./components/bullet";
export { EdnEditor } from "./components/edn-editor";
export { type EnumOption, EnumSelect } from "./components/enum-select";
export { FieldRow } from "./components/field-row";
export { useFieldWrite } from "./lib/field-write";
export { Button } from "./components/button";
export { Dialog } from "./components/dialog";
export { Segmented } from "./components/segmented";
export { iconOf, type IconName } from "./lib/form-icons";
export { IconButton } from "./components/icon-button";
export { KnobControl } from "./components/deferred-parts";
export { MENU_ROW, MENU_SURFACE, useMenuKeys } from "./components/menu";
export { MenuSeparator } from "./components/menu-separator";
export { InlineMarkdown, MdDocument, MdView } from "./components/md-view";
export { MD_FROM_ATTR } from "./lib/md-blocks";
export { NodeLinkRow } from "./components/node-link-row";
export { NodeSectionPoint, useNodeSections, type NodeSectionProps } from "./lib/node-sections";
export { NodeRow } from "./components/node-row";
export { RowTabProvider, useRowTab } from "./components/row-tab";
export { OutlineLine } from "./components/outline-line";
export { menuAnchor, menuAnchorOf } from "./lib/menu-anchor";
export {
  type CaretIntent,
  NodeTextHost,
  type NodeTextHostBinding,
  type NodeTextHostProps,
} from "./components/node-text-host";
export { type NodeTextPort } from "./components/node-text-port";
export { NoFrame } from "./components/no-frame";
export { NotFound } from "./components/not-found";
export { ChoiceMenu, type ChoiceMenuProps } from "./components/choice-menu";
export { PickerList } from "./components/picker-list";
export { SearchField } from "./components/search-field";
export { useTextTriggers } from "./components/use-text-triggers";
export { keysPlace, type EditedText, useEditedText, useShareText } from "./lib/edited-text";
export { Reveal, RowActions } from "./components/reveal";
export { PrefFieldRow } from "./components/pref-field-row";
export { SETTING_VALUE_CLASS } from "./components/setting-value";
export { type SidebarNavItem, SidebarRow, SidebarSection } from "./components/sidebar-row";
export { OptionChip, TagChip, TagChipGroup } from "./components/tag-chip";
export { ViewOptionsGlyph } from "./components/view-options-glyph";
export { anchorAt, useAnchoredPosition } from "./components/use-anchored-position";
export { useDismiss } from "./components/use-dismiss";
export { useDraftHistory } from "./components/use-draft-history";
export { useRevealMarkup } from "./components/use-reveal-markup";
export { ServerAway, ViewError, ViewErrorBoundary } from "./components/view-error-boundary";
export { WorkspaceBoundary } from "./components/workspace-boundary";
export { WorkspaceState } from "./components/workspace-state";
export { ViewNotLoaded, ViewUnavailable } from "./components/view-unavailable";

// The graph as the page holds it: nodes, values, the schema and its field
// types, references, instances, perspectives, and the replica's one query seam.
export {
  rowState,
  rowText,
  rowTitle,
  rowIsDocument,
  rowName,
  nameIn,
  refNameIn,
  refStateIn,
  rowTextOf,
  rowTextReadOnlyReason,
  shownNode,
  shownNodeId,
  showsAncestor,
} from "./lib/contextual-ref";
export {
  WriteHelp,
  writeHelp,
  failureText,
  isMissing,
  personRefusal,
  refusalNames,
} from "./lib/refusal";
export {
  clearAllowedRefIdsCache,
  emptyValueForType,
  initialValueForType,
  isValueMismatch,
  resolveAllowedRefIds,
  resolveAllowedRefIdsCached,
  resolveFieldTypeById,
} from "./lib/field-type";
export { isFieldHidden, resolveVisibleProps } from "./lib/field-visibility";
export {
  type CompletionReply,
  type CompletionRequest,
  type ModelCompletion,
  ModelCompletionService,
} from "./lib/model-completion";
export { type Board, type BoardCard, type BoardReply, BoardService } from "./lib/board";
export {
  type NodeLinkGraph,
  type NodeLinkGraphs,
  NodeLinkGraphService,
  type NodeLinkNode,
} from "./lib/node-link";
export {
  formatPropValue,
  isRowOpen,
  loadExpansion,
  loadIdSet,
  resolveProps,
  saveExpansionChanges,
  type ExpansionChanges,
  saveIdSet,
  type Expansion,
} from "./lib/graph-view";
export { forestRootIds, wireToOutlineMap } from "./lib/graph-projection";
export { changedRows } from "./lib/graph-rows";
export {
  canvasInstanceKey,
  childInstanceKey,
  hostOfInstance,
  instanceAncestorIds,
  isProjectedInstance,
  isOpenReference,
  isProjectedRow,
  MAIN_OUTLINE_HOST,
  mayBeInHost,
  nodeOfInstance,
  outlineHostOfPane,
  outlineInstanceKey,
  pageTitleInstanceKey,
  parentInstanceKey,
  placeOfInstance,
  openReferenceKey,
  projectedRowKey,
  projectedRowOf,
} from "./lib/instance-key";
export { isPinned, listPinnedNavItems } from "./lib/pinned";
export { rowsAbout } from "./lib/selection";
export {
  closesCycleOf,
  fieldUses,
  formatRefToken,
  nodeCandidates,
  placeOf,
  type RefCreation,
  REFERENCE_PICKS,
  referenceCandidates,
  refCreationOf,
  refSearchOf,
  refUses,
  selfAndAbove,
} from "./lib/refs";
export {
  fieldCarriersQuery,
  queryFieldCarriers,
  queryTaggedInstances,
  type SchemaHit,
  kindOfType,
  schemaZoomKind,
  taggedInstancesQuery,
} from "./lib/schema-zoom";
export {
  frameConfigOf,
  frameReport,
  type FrameView,
  frameViewOf,
  getViewConfig,
} from "./lib/frame-view";
export {
  applyViewFilters,
  type FieldValuesOf,
  fieldValuesOf,
  flattenBoardOrder,
  groupChildrenForBoard,
  groupWhere,
  isReadOffGraph,
  resolveTableColumns,
  sortChildrenForTable,
  type GroupSteps,
  type TableColumnSpec,
} from "./lib/frame-layout";
export { frameRows, type FrameRowsInput } from "./lib/frame-rows";
export { UNDO_DEPTH } from "./lib/undo-depth";
export {
  type PageCaptureTarget,
  capturePlace,
  CaptureTargetService,
  pageCapturePlanner,
  topLevelCapture,
} from "./lib/capture-target";
export {
  type Landing,
  LandingService,
  landOnce,
  provideLanding,
  stayHome,
  watchLanding,
} from "./lib/landing";
export {
  type DateTarget,
  DateTargetService,
  dateTarget,
  datesLead,
  leadsNowhere,
} from "./lib/date-target";
export {
  type LinkTarget,
  linkTargetOf,
  linkTo,
  type OpenTrigger,
  type TextTrigger,
  type TriggerPick,
} from "./lib/text-triggers";
export {
  type FieldEditorProps,
  type FieldRowProps,
  FieldEditorService,
  provideFieldEditor,
  useFieldEditor,
} from "./lib/field-editor";
export {
  type FrameRowProps,
  type FrameRowTextProps,
  type FrameSubject,
  FrameSubjectContext,
  type RowCondition,
  useFrameSubject,
} from "./lib/frame-subject";
export { isReferenceRow, resolveRowChrome, resolveRowRows } from "./lib/row-chrome";
export { type GraphRead, type GraphSource } from "./lib/graph-read";
export {
  type GraphChange,
  inScope,
  type PageScope,
  type PageGraphState,
  type ScopeSource,
  scopedWireOf,
  shownNodesOf,
} from "./lib/page-graph";
export {
  EMPTY_EDITOR,
  EMPTY_PROJECTION,
  editorTextPort,
  type PageEditor,
  PageEditorService,
  type PageProjection,
  PageProjectionService,
} from "./lib/page-ports";
export {
  type HeldBySplit,
  type HeldFromStart,
  type MatchingAdd,
  type MovePlace,
  type AddedTree,
  type DocumentWrite,
  type EditShowing,
  type PageWrites,
  type RowWay,
  RUN_PAUSE_MS,
  type TakenRow,
  type ViewProposal,
} from "./lib/page-writes";
export { isSpent, type CaretSpot, type PageEntry } from "./lib/text-history";
export {
  type FieldContext,
  fieldContextOf,
  type FieldContextSource,
  type SchemaIndex,
  liveRows,
  rowsOfKind,
  schemaOf,
  schemaOfGraph,
  trashedOf,
} from "./lib/schema";
export { viewHostsIn } from "./lib/view-hosts";
export { arrangesRow, mayDropUnder, outdentsRow, takesNewRows } from "./lib/takes-rows";
export {
  DEBUG_FIELDS_STORAGE_KEY,
  EXPANDED_STORAGE_KEY,
  EXPANSION_STORAGE_KEY,
  isSysPrefixed,
  type NodeMap,
  type OutlineNode,
  type PropValue,
  type TagBadge,
  WORKSPACE_ROOT_ID,
} from "./lib/types";
export { resultNodeIds } from "./lib/use-query-node-rows";
export {
  answerOf,
  conditionsEdn,
  derivedWith,
  type EdnRunner,
  type EnginePort,
  type FromEngine,
  type KbIndex,
  type NodeIndex,
  queryBacklinks,
  queryFamilyViewNodes,
  queryRecords,
  type QueryRecords,
  omitted,
  referrersInto,
  RemoteIndex,
  type Timers,
} from "./query";
export {
  answerMessage,
  type AnswerClock,
  type QueryAnswer,
  type QueryAnswers,
  type QueryFailure,
  ReplicaQueries,
} from "./lib/replica-queries";
export { useAnswersOf, useLastSettled } from "./lib/use-replica-queries";

// Pure helpers: bullets, the caret, class names, colours, the DOM, keys,
// labels, logging, markdown, motion, panes, pickers, pointers, routing,
// text, themes, timing and toasts.
export {
  BULLET_GEOMETRY,
  BULLET_GLYPH,
  BULLET_GLYPHS,
  BULLET_HALO_RADIUS,
  BULLET_INK,
  BULLET_QUERY_ICON,
  BULLET_SYS_OPACITY,
  bulletAppearance,
  type BulletAppearance,
  type BulletAppearanceInput,
  type BulletPaint,
  bulletRingDash,
  type BulletShape,
  outlineBulletAppearance,
  queryHandleStart,
  queryIconPath,
} from "./lib/bullet-mode";
export {
  offsetFromPoint,
  readCaretGeometry,
  verticalArrowDecision,
  type VerticalNavDecision,
} from "./lib/caret";
export { cn, ELEVATIONS, TYPE_STEPS } from "./lib/cn";
export { oklchToRgb, readTokenColor, toRenderableColor, provideColorTokens } from "./lib/css-color";
export {
  asElement,
  asInstance,
  FIELDS_SECTION_SELECTOR,
  fieldsSectionForSelector,
  fieldsSectionOfSelector,
  fieldsSectionProps,
  isTextEntry,
  isTyping,
  isTextNode,
  SIDEBAR_REGION_SELECTOR,
  sidebarRegionProps,
} from "./lib/dom";
export {
  bulletClickIntent,
  type Follow,
  type FollowFrom,
  type FollowHow,
  type FollowTarget,
  nodeTarget,
  OpenNodeContext,
  routePointerClick,
  useFollowThrough,
} from "./lib/follow";
export { type GraphLabelFace, graphLabelFont, wrapGraphLabel } from "./lib/graph-label";
export { GLYPH_COLUMN, guideLineStyle, HANGING_GLYPH, indentStyle } from "./lib/indent";
export { keptLoad } from "./lib/kept-load";
export { openAsQuery } from "./lib/open-as-query";
export { keepTabIn, tabStopsIn } from "./lib/keep-tab-in";
export {
  commandKey,
  composingAfter,
  isCompositionKey,
  keyChordEvent,
  keyHint,
} from "./lib/keychord";
export { currentKeymap, type KeyCall, keyCallOf, runKeyCall, tellKeymaps } from "./lib/keybindings";
export {
  ATTACH_FILE,
  ingestedOf,
  ingestPort,
  PASTE_KB_TEXT,
  PASTE_TEXT,
  provideIngest,
  type Ingested,
  type IngestHandler,
  type IngestPort,
  type MadeRows,
} from "./lib/ingest";
export { logError, logWarn } from "./lib/log";
export {
  getCaretSerializedOffset,
  INLINE_TEXT_CLASSES,
  insertLineBreak,
  KB_REF_ID_ATTR,
  readInlineInput,
  type RefLook,
  renderInlineMarkdown,
  revealMarkupAtSelection,
  serializeEditable,
  setCaretSerializedOffset,
} from "./lib/md-edit";
export { isImageFile } from "./lib/image-files";
export { assetSrcUrl, KB_TEXT_CLASS } from "./lib/md-inline";
export { HeldStill, prefersReducedMotion, useReducedMotion } from "./lib/motion";
export { MAIN_PANE, PaneContext, PanePageContext, usePane } from "./lib/pane";
export {
  type PaneReport,
  type PaneScreenPort,
  type PaneCarryOut,
  type PaneCommand,
  type PaneSelection,
} from "./lib/pane-screen";
export {
  CREATE_ROW_ID,
  orderCandidates,
  type PickerCandidate,
  pickerOptionId,
  type PickerRow,
  pickerRows,
} from "./lib/picker";
export { notePick, recentPicks } from "./lib/picker-recency";
export { recentNodes, recordRecent, useRecent } from "./lib/recents";
export {
  LONG_PRESS_MS,
  pastSlop,
  pointerKind,
  POINTER_SLOPS,
  type PointerKind,
} from "./lib/pointer-slop";
export type { CarryPress } from "./lib/press-gesture";

export {
  canGo,
  historyEntry,
  getPath,
  go,
  navigate,
  type OutlineLocation,
  outlinePath,
  replacePath,
  subscribePath,
} from "./lib/router";
export {
  type ReloadState,
  browserBuildEnv,
  followServerProtocol,
  reloadNow,
  watchForNewBuild,
} from "./lib/stale-build";
export {
  djb2Hash,
  fieldInkOn,
  hashTagColor,
  nodeTagColors,
  optionColorOf,
  TAG_PALETTE,
  tagChipColors,
  tagColorAlpha,
  tagColorOf,
  tagPalette,
  type TagPalette,
  UNTAGGED_COLOR,
} from "./lib/tag-color";
export { refLookOf } from "./lib/ref-look";
export { RefName } from "./components/ref-name";
export { hasText, textOr } from "./lib/text";
export {
  type Appearance,
  appearanceOf,
  type Prefs,
  type ThemePref,
  THEMES,
  type WidthPref,
  WIDTHS,
} from "./lib/theme";

export { OptionPreviewPoint, useOptionPreview, type PreviewSize } from "./lib/option-preview";
export {
  provideValueKind,
  ValueKindPoint,
  type EditHandle,
  type EditorMode,
  type FieldHandle,
  type FieldTypeKind,
  type RejectedInput,
  type ValueKindSpec,
  type ValueSurfaceProps,
  type ValueView,
} from "./lib/value-kind";
export {
  approach,
  approachRate,
  approachShare,
  clampStep,
  type CubicBezier,
  easeAt,
  readTiming,
  type Spring,
  springRate,
  springResponse,
  stepSpring,
  type Timing,
  TIMING_FALLBACK,
} from "./lib/timing";
export {
  aboutToWrite,
  deleteNodes,
  deleteOf,
  restoreNodes,
  restoreOf,
  wentTo,
} from "./lib/said-writes";
export { setToastSink, toast, type HeldText, type ToastAction, wordsOf } from "./lib/toast";
export { dropPlaceAt, lightDropPlace } from "./lib/drop-place";
export { toastHolding, toastRowTaken, useHeldDraft } from "./lib/lost-text";
export { copyText, putFlavours, writeFlavours, type ClipboardFlavours } from "./lib/copy";
export { useFocusReturn, usePickerKeys } from "./lib/use-picker";
export {
  focusIsFree,
  focusPage,
  focusPageIn,
  holdKeyboard,
  PAGE_KEYBOARD,
  pressKeepsKeyboard,
  takeFocus,
} from "./lib/page-keyboard";
export { followPersonInputs } from "./lib/person-inputs";
export {
  nothingHovers,
  useNarrowViewport,
  useNothingHovers,
  useVisibleFrame,
} from "./lib/viewport";
export { clearRooms, coveredBy, STAGE_CHROME } from "./lib/stage-room";
export { compactStage, useStageSize } from "./lib/stage-size";
export { BREAKOUT_CLASS, type BreakoutReach, useBreakoutShift } from "./lib/breakout";
export { EDGE_FADE_CLASS, useEdgeFade } from "./lib/edge-fade";
export { useLoadSeed } from "./lib/load-seed";
export { tagOpeningOf, tagRowViewOf, type TagOpening } from "./lib/tag-opening";

export { usePath } from "./lib/router.ts";
export { componentSchema } from "./lib/component-schema.ts";
