import { extensionActionId, type ExtensionDeclaration } from "@kb/contracts";
import { tagsExtension, templateActions } from "@kb/tags";
import { routinesExtension } from "@kb/routines";
import { agentExtension } from "@kb/agent";
import { atlasExtension } from "@kb/atlas";
import { backdropsExtension } from "@kb/backdrops";
import { canvasExtension } from "@kb/canvas";
import { chartExtension } from "@kb/chart";
import { collectionsExtension } from "@kb/collections";
import { checkExtension } from "@kb/check";
import { codeExtension } from "@kb/code";
import { docsExtension } from "@kb/docs";
import { galleryExtension } from "@kb/gallery";
import { governanceExtension } from "@kb/governance";
import { graphExtension } from "@kb/graph";
import {
  LOCK_IDS,
  LOCK_PEOPLE,
  declaredLocksOf,
  placedLocksOf,
  lockPageActions,
  locksExtension,
} from "@kb/locks";
import { labExtension } from "@kb/lab";
import { daysExtension } from "@kb/days";
import { locationsExtension } from "@kb/locations";
import { outlineExtension } from "@kb/outline";
import { themesExtension } from "@kb/themes";
import { transistorExtension } from "@kb/transistor";
import { yorhaExtension } from "@kb/yorha";
import { zzzExtension } from "@kb/zzz";

/**
 * Every family kb's build declares, in order. The order is data a fresh
 * store keeps: it orders the families' view types under `sys.views`, after
 * core's.
 */
export const FAMILIES: readonly ExtensionDeclaration[] = [
  governanceExtension,
  outlineExtension,
  collectionsExtension,
  graphExtension,
  docsExtension,
  canvasExtension,
  labExtension,
  checkExtension,
  codeExtension,
  chartExtension,
  locationsExtension,
  backdropsExtension,
  themesExtension,
  zzzExtension,
  transistorExtension,
  yorhaExtension,
  galleryExtension,
  daysExtension,
  atlasExtension,
  agentExtension,
  routinesExtension,
  locksExtension,
  tagsExtension,
];

export const familyPageActions = [
  ...lockPageActions,
  ...templateActions.map(({ effect, ...def }) => ({
    def: { ...def, id: extensionActionId(tagsExtension.name, def.id) },
    effect,
    bundled: tagsExtension.name,
    source: "ext:" + tagsExtension.name,
    aliases: [],
  })),
];
/** Undo compares the entries and replays the personal change through the family’s actions. */
export const lockRecords = {
  ids: LOCK_IDS,
  people: LOCK_PEOPLE,
  placed: placedLocksOf,
  declared: declaredLocksOf,
};
