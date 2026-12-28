/** Going to Trash (DESIGN-UI.md → Trash): from its row in the sidebar, or by its command in ⌘K. */
import { isTrashOn, SYSTEM_IDS } from "@kb/model";
import { browserHost, followToPage, type Command, navigate, type SchemaIndex } from "@kb/ui-sdk";
import { nodePath } from "@kb/views";

const { trash } = SYSTEM_IDS;

/**
 * Whether Trash is somewhere to go: while deletes go there, or, where they
 * are final, while something is in it.
 */
export const hasTrash = (schema: SchemaIndex): boolean =>
  schema.has(trash) && (isTrashOn(schema) || (schema.get(trash)?.children.length ?? 0) > 0);

/** Open Trash's page, the keyboard with it. */
export function goToTrash(): void {
  navigate(nodePath(trash));
  followToPage();
}

/** "Go to Trash", the command node core seeds. */
export const goToTrashCommand: Command = {
  id: SYSTEM_IDS.cmdGoTrash,
  menu: { where: "global" },
  when: () => hasTrash(browserHost().schema()),
  run: goToTrash,
};
