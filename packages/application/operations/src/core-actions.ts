import { subscribeDef, subscribeEffect, upcomingDef, upcomingEffect } from "./notifications.ts";
import {
  extensionRemoveDeleteDef,
  extensionRemoveDeleteEffect,
  extensionRemovePreviewDef,
  extensionRemovePreviewEffect,
} from "./extension-uninstall.ts";
import { captureSubmitDef, captureSubmitEffect } from "./capture-submit.ts";
import { capturePairCodeDef, captureRevokeDef } from "./capture-devices.ts";
import {
  capturePairCodeEffect,
  capturePairDef,
  capturePairEffect,
  captureRevokeEffect,
} from "./capture-pairing.ts";
import {
  extensionUpdateDef,
  extensionUpdateEffect,
  extensionOutdatedDef,
  extensionOutdatedEffect,
  extensionRemoveDef,
  extensionRemoveEffect,
  extensionLinkDef,
  extensionLinkEffect,
  extensionUnlinkDef,
  extensionUnlinkEffect,
  extensionGcDef,
  extensionGcEffect,
} from "./extension-lifecycle.ts";
import {
  marketplaceAddDef,
  marketplaceAddEffect,
  marketplaceRemoveDef,
  marketplaceRemoveEffect,
  marketplaceUpdateDef,
  marketplaceUpdateEffect,
  marketplaceListDef,
  marketplaceListEffect,
} from "./extension-marketplace.ts";
import { extensionDiffDef, extensionDiffEffect } from "./extension-review.ts";
import { coreNative, type RegisteredAction } from "./invoke.ts";
import type { TextFormats } from "@kb/outline-paste";
import { isomorphicActionsFor } from "./isomorphic-actions.ts";
import { extensionInstallDef, extensionInstallEffect } from "./extension-install.ts";
import { assetUploadDef, assetUploadEffect } from "./assets.ts";
import {
  sandboxImportLegacyDef,
  sandboxImportLegacyEffect,
  sandboxTrustDef,
  sandboxTrustEffect,
  sandboxTrustedDef,
  sandboxTrustedEffect,
  sandboxUntrustDef,
  sandboxUntrustEffect,
} from "./trust.ts";
import { graphRunDef, graphRunEffect } from "./actions.ts";
import {
  extensionFootprintDef,
  extensionFootprintEffect,
  extensionImpactDef,
  extensionImpactEffect,
  extensionListDef,
  extensionListEffect,
  extensionSettingsDef,
  extensionSettingsEffect,
  extensionSwitchDef,
  extensionSwitchEffect,
} from "./extensions.ts";
import { kbManifestDef, kbManifestEffect } from "./manifest.ts";
import {
  lockAdoptDef,
  lockAdoptEffect,
  lockAdoptPreviewDef,
  lockAdoptPreviewEffect,
  lockReleaseDef,
  lockReleaseEffect,
  lockReleasePreviewDef,
  lockReleasePreviewEffect,
} from "./lock-release.ts";
import { nodePurgeDef, nodePurgeEffect } from "./node-purge.ts";
import { viewsMigrateDef, viewsMigrateEffect } from "./views-migrate.ts";
import {
  renderViewActionEffect,
  renderViewDef,
  renderViewsActionEffect,
  renderViewsDef,
} from "./render.ts";
import {
  procedureListDef,
  procedureListEffect,
  procedureStatusDef,
  procedureStatusEffect,
  procedureStepDef,
  procedureStepEffect,
} from "./procedure.ts";
import {
  migrationApplyDef,
  migrationApplyEffect,
  migrationKeepDef,
  migrationKeepEffect,
  migrationListDef,
  migrationListEffect,
  migrationPlanDef,
  migrationPlanEffect,
  migrationPreviewDef,
  migrationPreviewEffect,
  migrationProgressDef,
  migrationProgressEffect,
  migrationRollbackDef,
  migrationRollbackEffect,
  migrationVerifyDef,
  migrationVerifyEffect,
} from "./migration.ts";
import {
  storeBackupDef,
  storeBackupEffect,
  storeBackupsDef,
  storeBackupsEffect,
  storeRestoreDef,
  storeRestoreEffect,
} from "./store-backup.ts";
import { trashListDef, trashListEffect } from "./trash-list.ts";
import {
  uiCaptureDef,
  uiCaptureEffect,
  uiNavigateDef,
  uiNavigateEffect,
  uiScreenDef,
  uiScreenEffect,
  uiSelectDef,
  uiSelectEffect,
} from "./ui.ts";

/**
 * The actions that reach a service only the invoke tip's composition root can
 * provide: a workspace port (saved queries, views, assets, code trust), the registry's
 * own catalogs (actions, views, extensions), or the screens of the UI tabs;
 * and what a page asks of the store and not of its own copy: what is in Trash,
 * and deleting it for good (`trash-list.ts`).
 */
const portActions: readonly RegisteredAction[] = [
  coreNative(extensionUpdateDef, extensionUpdateEffect),
  coreNative(extensionOutdatedDef, extensionOutdatedEffect),
  coreNative(extensionRemoveDeleteDef, extensionRemoveDeleteEffect),
  coreNative(extensionRemovePreviewDef, extensionRemovePreviewEffect),
  coreNative(extensionRemoveDef, extensionRemoveEffect),
  coreNative(extensionLinkDef, extensionLinkEffect),
  coreNative(extensionUnlinkDef, extensionUnlinkEffect),
  coreNative(extensionGcDef, extensionGcEffect),
  coreNative(marketplaceAddDef, marketplaceAddEffect),
  coreNative(marketplaceRemoveDef, marketplaceRemoveEffect),
  coreNative(marketplaceUpdateDef, marketplaceUpdateEffect),
  coreNative(marketplaceListDef, marketplaceListEffect),
  coreNative(graphRunDef, graphRunEffect),
  coreNative(assetUploadDef, assetUploadEffect),
  coreNative(subscribeDef, subscribeEffect),
  coreNative(upcomingDef, upcomingEffect),
  coreNative(captureSubmitDef, captureSubmitEffect),
  coreNative(capturePairDef, capturePairEffect),
  coreNative(capturePairCodeDef, capturePairCodeEffect),
  coreNative(captureRevokeDef, captureRevokeEffect),
  coreNative(renderViewDef, renderViewActionEffect),
  coreNative(renderViewsDef, renderViewsActionEffect),
  coreNative(kbManifestDef, kbManifestEffect),
  coreNative(extensionSwitchDef, extensionSwitchEffect),
  coreNative(extensionInstallDef, extensionInstallEffect),
  coreNative(extensionFootprintDef, extensionFootprintEffect),
  coreNative(extensionImpactDef, extensionImpactEffect),
  coreNative(extensionListDef, extensionListEffect),
  coreNative(extensionDiffDef, extensionDiffEffect),
  coreNative(extensionSettingsDef, extensionSettingsEffect),
  coreNative(viewsMigrateDef, viewsMigrateEffect),
  coreNative(trashListDef, trashListEffect),
  coreNative(lockReleasePreviewDef, lockReleasePreviewEffect),
  coreNative(lockReleaseDef, lockReleaseEffect),
  coreNative(lockAdoptPreviewDef, lockAdoptPreviewEffect),
  coreNative(lockAdoptDef, lockAdoptEffect),
  coreNative(nodePurgeDef, nodePurgeEffect),
  coreNative(storeBackupDef, storeBackupEffect),
  coreNative(storeBackupsDef, storeBackupsEffect),
  coreNative(storeRestoreDef, storeRestoreEffect),
  coreNative(procedureListDef, procedureListEffect),
  coreNative(procedureStatusDef, procedureStatusEffect),
  coreNative(procedureStepDef, procedureStepEffect),
  coreNative(migrationListDef, migrationListEffect),
  coreNative(migrationPlanDef, migrationPlanEffect),
  coreNative(migrationProgressDef, migrationProgressEffect),
  coreNative(migrationPreviewDef, migrationPreviewEffect),
  coreNative(migrationApplyDef, migrationApplyEffect),
  coreNative(migrationVerifyDef, migrationVerifyEffect),
  coreNative(migrationKeepDef, migrationKeepEffect),
  coreNative(migrationRollbackDef, migrationRollbackEffect),
  coreNative(uiScreenDef, uiScreenEffect),
  coreNative(uiNavigateDef, uiNavigateEffect),
  coreNative(uiSelectDef, uiSelectEffect),
  coreNative(uiCaptureDef, uiCaptureEffect),
  coreNative(sandboxTrustDef, sandboxTrustEffect),
  coreNative(sandboxImportLegacyDef, sandboxImportLegacyEffect),
  coreNative(sandboxUntrustDef, sandboxUntrustEffect),
  coreNative(sandboxTrustedDef, sandboxTrustedEffect),
];

export const coreActionsFor = (formats: TextFormats): readonly RegisteredAction[] => [
  ...isomorphicActionsFor(formats),
  ...portActions,
];
