export { pinnedBackups } from "./backup-pins.ts";
export {
  ACTORS,
  AGENT_ACTOR,
  ActorSchema,
  PersonRefSchema,
  actorKind,
  personRef,
} from "./actor.ts";
export type { Actor, ActorKind, PersonRef } from "./actor.ts";

export { byNodeId, canonicalJson, canonicalJsonl, canonicalJsonlOf } from "./canonical.ts";
export {
  DomainError,
  domainError,
  domainFromResolve,
  ensureDomainError,
  isDomainError,
  receiptCodeOf,
  syncDomain,
} from "./errors.ts";
export { DELETED, extractMentions, goneMention, mentionSpans, replaceMentions } from "./mention.ts";
export {
  inlineSpanSource,
  isSafeHref,
  parseInlineSource,
  type InlineSeg,
  type InlineSpan,
} from "./inline.ts";
export { documentTitle, parseBlocks, type Block, type BlockAlign } from "./block.ts";
export {
  markupWords,
  mentionReading,
  nodeName,
  plainWords,
  refName,
  refStateOf,
  type MentionReading,
  type RefForm,
  type RefState,
  UNTITLED,
} from "./display-text.ts";

export { lockMerge } from "./lock-merge.ts";
export { mergeNodeSets, type FieldMerge } from "./merge.ts";

export { present } from "./present.ts";

export { FailureCodeSchema } from "./failure.ts";
export type { CodedError, FailureCode } from "./failure.ts";
export {
  FIELD_TYPES,
  FIELD_TYPE_OPTION_IDS,
  FIELD_TYPE_OPTIONS,
  acceptsValueKind,
  allowedRefIdsOf,
  cardinalityOf,
  childrenTargetQuery,
  declaresOptionSet,
  fieldTypeOf,
  fieldTypeOptionOf,
  fieldTypeValue,
  isFieldType,
  migrateFieldTypeValues,
  isAcyclicField,
  targetQueryOf,
  targetTagsOf,
  isWeakField,
} from "./field-type.ts";
export type { Cardinality, FieldType } from "./field-type.ts";
export {
  conformsToType,
  migrateDateValues,
  normalizeUrl,
  parseTypedValue,
  valueSource,
} from "./field-value.ts";
export { isLinkAddress, isWebAddress } from "./link-address.ts";
export type { NumberSeparators, ParseContext, ParsedValue } from "./field-value.ts";
export {
  configures,
  isShipped,
  isWritableField,
  fieldWriting,
  systemTxRefusal,
  systemWriteRefusal,
} from "./system-write.ts";
export { creationChangesOf, creationOf, withoutCreationFields } from "./creation.ts";
export { settingsOf } from "./settings.ts";
export type { Setting } from "./settings.ts";
export { formatSecretRef, parseSecretRef, secretRefLabel } from "./secret-ref.ts";
export type { SecretRef } from "./secret-ref.ts";
export type { NodeOf } from "./system-write.ts";
export { writeRefusalMessage, writeRefusalOf } from "./write-refusal.ts";
export type { WriteRefusal } from "./write-refusal.ts";
export {
  LOCK_PARTS,
  LOCK_PEOPLE,
  declaredLocksOf,
  encodeLockDeclaration,
  encodeLockRelease,
  encodePlacedLock,
  lockDeclarationIssue,
  schemaNamespaceIssue,
  lockReleaseOf,
  placedLocksOf,
  lockRecordsOf,
  unreadableLockMessage,
  joinDeclarations,
  joinLocks,
  type LockDeclaration,
  type LockFieldDeclaration,
  type LockPart,
  type LockReleaseRecord,
  type LockTagDeclaration,
  type PlacedLockEntry,
} from "./lock-record.ts";
export {
  fieldValueLockOf,
  holderLockCoverage,
  lockGestureRefusal,
  extensionHoldsLock,
  lockHolderLabel,
  lockRefusalFor,
  lockTxRefusal,
  locksOn,
  nodeLockOf,
  type Gesture,
  type HoldsLock,
  type LockRule,
} from "./lock.ts";
export { convertLegacyLocks, legacyLockCollision } from "./lock-legacy.ts";
export {
  addDays,
  addMonths,
  dayAt,
  dayNumber,
  formatDay,
  parseDateInput,
  parseDay,
  weekday,
} from "./local-date.ts";
export type { LocalDate } from "./local-date.ts";
export {
  COMMIT_FIELDS,
  LIST_NAMES,
  MIGRATION_STATES,
  LOCK_FIELDS,
  SYSTEM_IDS,
  clockSampler,
  currentIso,
  currentLocalDate,
  isoFromMillis,
  extensionNameOf,
  extensionNodeId,
  freshId,
  isNodeIdShaped,
  isPlainlyNodeId,
  isSysPrefixed,
  migrationRecordId,
  migrationStateId,
  nowIso,
  sameValue,
} from "./model.ts";
export type { ClockSample, KbNode, MigrationState, NodeId, PropValue } from "./model.ts";
export {
  decodeNodeConfig,
  encodeNodeConfig,
  encodeNodeSetting,
  firstBool,
  firstNum,
  firstRef,
  firstStr,
  manyOf,
  oneOf,
  writeBool,
  writeNum,
  writeRef,
  writeStr,
} from "./node-config.ts";
export type { ConfigSlot, ConfigSlots, NodeProps, SlotWrite, Writable } from "./node-config.ts";
export { KbNodeSchema, PropValueSchema, decodeStoredNode, decodeStoredTx } from "./node-schema.ts";
export {
  DEFAULT_MAX_DEPTH,
  LIST_ONTOLOGIES_QUERY,
  ONTOLOGY_TARGET_QUERY,
  describeReason,
  isOntologyNode,
  ontologyClosureMode,
  resolveOntology,
} from "./ontology.ts";
export type { MemberReason, OntologyResolution } from "./ontology.ts";
export {
  chipTagsOf,
  isChipTag,
  definesKind,
  isEmptyRow,
  refValuesOf,
  strValueOf,
  tagIdsNamed,
  typeRefsOf,
  type Made,
  type NodeLike,
} from "./node-like.ts";
export { isScaffolding } from "./scaffolding.ts";
export {
  contextualTargetOf,
  isContextualRef,
  shownNodeOf,
  shownWalk,
  type ShownRow,
} from "./contextual-ref.ts";
export { pinnedRefIds, pinnedRefIdsFor, pinsOf } from "./pins.ts";
export { own } from "./own.ts";
export { selectionRoots } from "./selection.ts";
export {
  inTrashOf,
  isTrashOn,
  meantBy,
  movesTrash,
  emptyTrashNode,
  splitProvenance,
  TRASH_FIELDS,
  trashProvenanceOf,
  trashRootOf,
  trashedIn,
  comesOutBefore,
  comesOutWith,
  type InTrash,
} from "./trash.ts";
export {
  withCommitNotes,
  judgedWrite,
  outOfTrash,
  planReturn,
  provenancesOf,
  removedBy,
  wayOutOfTrash,
  withProvenances,
} from "./trash-write.ts";
export type { JudgedWrite, Provenances, WayOut } from "./trash-write.ts";
export {
  goingWith,
  keepsNothing,
  planPurge,
  planRemoval,
  subtreesOf,
  type Keeps,
  type Removal,
} from "./removal.ts";
export { writtenIn, type Written } from "./written.ts";
export { descriptionOf, descriptionValueOf } from "./description.ts";
export {
  isA,
  kindsOf,
  nodesOfKind,
  tagAncestors,
  tagChains,
  templateFieldsOf,
  templateSourcesOf,
  type TagChains,
} from "./tag-kinds.ts";
export { closesCycle, type NodeLookup } from "./ref-chain.ts";
export { IndexedNodes } from "./node-graph.ts";
export { StoreState, type StoredGraph } from "./store-state.ts";
export type { NodeGraph } from "./node-graph.ts";
export { isUnder, walkUp } from "./forest.ts";
export { compareRootOrder, rankBetween, rankForInsert, rankOf, siblingSlots } from "./order.ts";
export { rankTx } from "./rank-tx.ts";
export type { RankSlot, SiblingGroups, Slots } from "./order.ts";
export {
  placedRank,
  planNodeAdd,
  planNodeMove,
  planNodePutBack,
  projectPropEdits,
  type NodeAddPlanInput,
  type PropEdits,
  type PropEntry,
} from "./node-write.ts";
export { hasQueryDef, isQueryNode, queryDefOf, queryTextOf } from "./query-node.ts";
export type { QueryNodeDef } from "./query-node.ts";
export { ResolveError, resolveFieldIn, resolveTagIn } from "./resolve.ts";

export {
  ActionSchemaError,
  isActionSchema,
  isStandardSchemaV1,
  isZodError,
  parseBySchema,
  requiresKey,
  schemaToJsonSchema,
} from "./schema-seam.ts";
export type { ActionSchema } from "./schema-seam.ts";

export {
  KNOB_COLOR,
  KnobSchema,
  knobDefaults,
  knobNumber,
  knobSchemaError,
  knobValue,
  type ColorKnob,
  type Knob,
  type KnobValue,
  type KnobValues,
  type NumberKnob,
  type SeedKnob,
} from "./knob.ts";

export { seededCommand, seededField, seededTag } from "./seed-builders.ts";

export { retireSeeded } from "./retire-seed.ts";
export { VIEWS_MIGRATION, type SeedRetirement } from "./seed-retirement.ts";

export {
  chosenProps,
  declaredChoice,
  declaredIdOf,
  declaredOptionId,
  retiredOption,
  type DeclaredOptions,
  type DeclaredOptionSet,
  type SeedOption,
} from "./declared-option.ts";
export { nodesAfter } from "./tx-over.ts";
export { applyTx, changedFields, fieldChanged, diffTx, txIntegrityError, writesOf } from "./tx.ts";
export { seenError, seenOf, TEXT_CHANGED, type Seen } from "./seen.ts";
export type { KbTx, StoreTx, NodeWrite } from "./tx.ts";
export { recordedTx } from "./tx.ts";
export { excerptOf, graphemes } from "./graphemes.ts";
export { WRITE_KINDS, partDiff, visibleText, writeChange } from "./write-change.ts";

export {
  DOCS_VIEW_OPTION,
  VIEW_FAMILY_OPTIONS,
  VIEW_NODE_TARGET_QUERY,
  VIEW_OPTION_TARGET_QUERY,
  defaultViewIdOf,
  defaultViewTypeOf,
  TAG_VIEWS,
  tagViewsOf,
  type TagViewRole,
  familyDefaultViewOf,
  familyViewIdOf,
  docsViewNameError,
  docsViewNameOf,
  isDocsView,
  viewsWithDefault,
  docsViewProps,
  familyViewNodesQuery,
  hostViewIds,
  isViewNode,
  viewFamilyTargetQuery,
  viewIdOfOption,
  viewOptionId,
  viewOptionOf,
  viewHostsOf,
} from "./view-node.ts";
export type { DocsViewSpec, ViewFamily, ViewHostOf } from "./view-node.ts";
export {
  LEGACY_PERSPECTIVE_TAG,
  LEGACY_VIEW_MODE_FIELD,
  PERSPECTIVE_RENDERER_FIELD,
  docsViewNodeId,
  frameViewNodeId,
  legacyViewShapes,
  migrateToViewNodes,
  LEGACY_FRAME_RETIREMENTS,
  LEGACY_GRAPH_RETIREMENTS,
} from "./view-migration.ts";
export type { LegacyDocsView } from "./view-migration.ts";
export { isValidWorkspaceName } from "./workspace-name.ts";
export {
  relationFieldFit,
  relationFieldsFor,
  type RelationFieldChoice,
  relationInverseOf,
  relationMisfit,
} from "./relation.ts";

export {
  MEDIA_EXTENSIONS,
  assetMediaType,
  assetUrl,
  assetEmbedsOf,
  isAssetPath,
  mediaKindFromHref,
  textHasAssetRef,
  type AssetMediaKind,
} from "./asset.ts";

export {
  DISPLAY_DEFAULTS,
  DISPLAY_OPTIONS,
  displayDefaultId,
  eachDisplayOption,
  displayOptionsOf,
  displaySettingFields,
  displaySettingIds,
  displaySettingRetirements,
  displaySettingsOf,
  displaySettingValues,
  type DisplayOption,
  type DisplaySettings,
  type PreviewKind,
} from "./display.ts";

export { fieldShowOf, fieldsInOrder, pinnedFirst, seededShowField } from "./field-display.ts";
export {
  checkEdits,
  checkOf,
  isDocumentOf,
  nodeTitleOf,
  nodeWrittenTextOf,
  togglesChecked,
} from "./tag-behaviour.ts";

export { roleNodeId, roleSelections, type RoleDefinition } from "./roles.ts";
export { ADDITIVE_FIELDS } from "./system-write.ts";
export type { FieldOptions } from "./seed-builders.ts";
export { ranksFor } from "./order.ts";
