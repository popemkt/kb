export { GraphIndex } from "./index/graph-index.ts";
export { derivedWith, nodeMentions } from "./index/derived.ts";
export type { DerivedRef, DerivedSources, KeyRef, ValueRefCarrier } from "./index/derived.ts";
export { KbIndexService, liveNodes, referrersInto } from "./index/index.ts";
export type { SearchDocument, TextCandidates } from "./index/text-search.ts";
export type { AskedQuery, KbIndex, NodeIndex } from "./index/index.ts";
export { ReadMemo } from "./index/read-memo.ts";
export {
  answered,
  classifyQueryError,
  datalogRows,
  engineOf,
  QueryEngineService,
  QueryError,
} from "./index/engine.ts";
export type { EdnRunner, QueryEngine } from "./index/engine.ts";
export { answerOf } from "./index/answer.ts";
export type { QueryAnswer, QueryRequest, QueryTransport } from "./index/answer.ts";
export { inThreadPort, RemoteIndex, serveIndex } from "./index/remote.ts";
export type { EnginePort, FromEngine, Timers, ToEngine } from "./index/remote.ts";
export { parseEdn } from "./ir/kb-dialect.ts";
export { printEdn } from "./ir/kb-print.ts";
export { QUERY_CARRIER } from "./ir/query-references.ts";
export { omitted, trashedAmong } from "./ir/shown-query.ts";
export { canonicalConditions, lift, lowerIr } from "./ir/conditions.ts";
export { readMatch, readQuery, requirementsOf, unheld } from "./ir/requirements.ts";
export { conditionGraph, conditionsMatcher } from "./ir/evaluate.ts";
export type {
  CompareOp,
  Condition,
  ConditionEdge,
  ConditionOf,
  ConditionRow,
  ConditionValue,
  GroupOf,
  Lifted,
  NarrowingCondition,
} from "./ir/conditions.ts";
export { queryRecords } from "./records.ts";
export type { QueryRecords } from "./records.ts";
export {
  LIST_ALL_NODES_QUERY,
  LIST_FIELDS_QUERY,
  LIST_TAGS_QUERY,
  backlinksQuery,
} from "./queries.ts";
