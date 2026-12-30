import type { TextFormats } from "@kb/outline-paste";
import type { IsomorphicActionEnv } from "@kb/contracts";
import { coreNative, type RegisteredAction } from "./invoke.ts";
import {
  fieldDefineDef,
  fieldDefineEffect,
  graphQueryDef,
  graphQueryEffect,
  graphSearchDef,
  graphSearchEffect,
  graphChangesDef,
  graphChangesEffect,
  nodeAddDef,
  nodeAddEffect,
  nodeDeleteDef,
  nodeDeleteEffect,
  nodeGetDef,
  nodeGetEffect,
  nodeMergeDef,
  nodeMergeEffect,
  nodeUpdateDef,
  nodeUpdateEffect,
  tagDefineDef,
  tagDefineEffect,
} from "./actions.ts";
import { nodeAddTreeDef, nodeAddTreeEffect } from "./node-add-tree.ts";
import { nodeLockDef, nodeLockEffect, nodeUnlockDef, nodeUnlockEffect } from "./lock-actions.ts";
import { nodeBatchDef, nodeBatchEffect } from "./node-batch.ts";
import { nodeExportDef, nodeExportEffect } from "./node-export.ts";
import { nodePutBackDef, nodePutBackEffect } from "./node-put-back.ts";
import { nodeRestoreDef, nodeRestoreEffect } from "./trash.ts";
import { viewProposeDef, viewProposeEffect } from "./view-propose.ts";
import { viewOpeningsDef, viewOpeningsEffect } from "./view-openings.ts";
import { ontologyMembersDef, ontologyMembersEffect } from "./ontology.ts";

/** The handlers whose complete environment exists in every runtime. */
export const isomorphicActionsFor = (
  formats: TextFormats,
): readonly RegisteredAction<IsomorphicActionEnv>[] => [
  coreNative(nodeAddDef, nodeAddEffect),
  ...(formats.readers.length === 0
    ? []
    : [coreNative(nodeAddTreeDef(formats), nodeAddTreeEffect.bind(null, formats))]),
  coreNative(nodeBatchDef, nodeBatchEffect),
  coreNative(nodeUpdateDef, nodeUpdateEffect),
  coreNative(nodeDeleteDef, nodeDeleteEffect),
  coreNative(nodeLockDef, nodeLockEffect),
  coreNative(nodeUnlockDef, nodeUnlockEffect),
  coreNative(nodeRestoreDef, nodeRestoreEffect),
  coreNative(nodePutBackDef, nodePutBackEffect),
  coreNative(nodeMergeDef, nodeMergeEffect),
  coreNative(nodeGetDef, nodeGetEffect),
  ...(formats.all.length === 0
    ? []
    : [coreNative(nodeExportDef(formats), nodeExportEffect.bind(null, formats))]),
  coreNative(fieldDefineDef, fieldDefineEffect),
  coreNative(tagDefineDef, tagDefineEffect),
  coreNative(graphQueryDef, graphQueryEffect),
  coreNative(graphSearchDef, graphSearchEffect),
  coreNative(graphChangesDef, graphChangesEffect),
  coreNative(ontologyMembersDef, ontologyMembersEffect),
  coreNative(viewProposeDef, viewProposeEffect),
  coreNative(viewOpeningsDef, viewOpeningsEffect),
];
