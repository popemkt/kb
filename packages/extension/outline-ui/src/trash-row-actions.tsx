/**
 * The end of a row that is in Trash by itself (DESIGN-UI.md → Trash):
 * Restore and Delete for good, as the row's menu has them.
 */
import { ArrowUUpLeftIcon, TrashIcon } from "@phosphor-icons/react";
import {
  browserHost,
  deleteNodes,
  IconButton,
  restoreNodes,
  RowActions,
  useIsActive,
  useIsSelected,
} from "@kb/ui-sdk";

export function TrashRowActions({
  nodeId,
  instanceKey,
}: {
  readonly nodeId: string;
  readonly instanceKey: string;
}) {
  // Of a list of rows that each have two, Tab goes through those of the one the keyboard is on.
  const isSelected = useIsSelected(nodeId, instanceKey);
  const isActive = useIsActive(nodeId, instanceKey);
  const tabIndex = isSelected || isActive ? 0 : -1;
  // It is of this row, whatever was selected, and once the row is gone the
  // selection and the keyboard go on from it to the row beside it.
  const select = () => browserHost().selectNode(nodeId, instanceKey);
  return (
    <RowActions touch="focus">
      <IconButton
        label="Restore"
        icon={ArrowUUpLeftIcon}
        tabIndex={tabIndex}
        onClick={() => {
          select();
          void restoreNodes(browserHost().writes, [nodeId]);
        }}
      />
      <IconButton
        label="Delete for good"
        icon={TrashIcon}
        tabIndex={tabIndex}
        onClick={() => {
          select();
          void deleteNodes(browserHost().writes, [nodeId]);
        }}
      />
    </RowActions>
  );
}
