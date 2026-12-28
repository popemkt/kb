/**
 * The end of a row that is in Trash by itself (DESIGN-UI.md → Trash):
 * Restore and Delete for good, each where the row's menu has it.
 */
import { ArrowBendUpLeftIcon, TrashIcon } from "@phosphor-icons/react";
import {
  browserHost,
  deleteNodes,
  deleteOf,
  IconButton,
  restoreNodes,
  restoreOf,
  RowActions,
  useGraphRead,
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
  const { schema } = useGraphRead();
  // Of a list of rows that each have two, Tab goes through those of the one the keyboard is on.
  const isSelected = useIsSelected(nodeId, instanceKey);
  const isActive = useIsActive(nodeId, instanceKey);
  const tabIndex = isSelected || isActive ? 0 : -1;
  const restores = restoreOf([nodeId], schema);
  const deletes = deleteOf([nodeId], schema);
  // It is of this row, whatever was selected, and once the row is gone the
  // selection and the keyboard go on from it to the row beside it.
  const select = () => browserHost().selectNode(nodeId, instanceKey);
  return (
    <RowActions touch="focus">
      {restores !== null && (
        <IconButton
          label={restores.label}
          icon={ArrowBendUpLeftIcon}
          tabIndex={tabIndex}
          onClick={() => {
            select();
            void restoreNodes(browserHost().writes, [nodeId]);
          }}
        />
      )}
      {deletes !== null && (
        <IconButton
          label={deletes.label}
          icon={TrashIcon}
          tabIndex={tabIndex}
          onClick={() => {
            select();
            void deleteNodes(browserHost().writes, [nodeId]);
          }}
        />
      )}
    </RowActions>
  );
}
