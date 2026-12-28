/**
 * The bar a pane has over a page that is in Trash, and over Trash itself
 * while something is in it (DESIGN-UI.md → Trash): where the node is and the
 * way out of there, or the one thing that is done to all of it.
 */
import { TrashIcon } from "@phosphor-icons/react";
import { SYSTEM_IDS } from "@kb/model";
import {
  browserHost,
  Button,
  deleteNodes,
  deleteOf,
  followToPage,
  nameIn,
  restoreNodes,
  restoreOf,
  textOr,
  useGraphRead,
  useOpenNode,
} from "@kb/ui-sdk";

/** Every node that is in Trash by itself, as the page holds it when it is asked. */
const everyRoot = () => browserHost().schema().get(SYSTEM_IDS.trash)?.children ?? [];

function EmptyTrash() {
  return (
    <Button
      variant="ghost"
      className="ml-auto"
      onClick={() => void deleteNodes(browserHost().writes, everyRoot())}
    >
      Empty Trash
    </Button>
  );
}

/** `id`, the page's node, in Trash with its root `root`, which is what a restore takes out. */
function InTrash({ id, root }: { readonly id: string; readonly root: string }) {
  const { schema } = useGraphRead();
  const open = useOpenNode();
  const name = textOr(nameIn(schema, root), "(empty)");
  const restores = restoreOf([root], schema);
  // It names one node, so it offers to delete that one and no other.
  const deletes = id === root ? deleteOf([root], schema) : null;
  return (
    <>
      <TrashIcon size={13} weight="bold" className="shrink-0 text-muted-foreground" aria-hidden />
      <span className="shrink-0 font-medium text-foreground">In Trash</span>
      {id !== root && (
        <span className="flex min-w-0 gap-1 text-muted-foreground">
          with
          <button
            type="button"
            className="min-w-0 truncate underline underline-offset-2 hover:text-foreground"
            onClick={() => open(root)}
          >
            {name}
          </button>
        </span>
      )}
      <span className="ml-auto flex min-w-0 items-center gap-1">
        {restores !== null && (
          <Button
            variant="ghost"
            className="min-w-0 truncate"
            title={`${restores.label} ${name}`}
            onClick={() => {
              // The page stays, and the button it was pressed on goes with the bar.
              followToPage();
              void restoreNodes(browserHost().writes, [root]);
            }}
          >
            {restores.label}
            {/* A finger sees no tooltip, and it is not the page's node that comes out. */}
            {id !== root && <span className="hidden pointer-coarse:inline"> {name}</span>}
          </Button>
        )}
        {deletes !== null && (
          <Button variant="ghost" onClick={() => void deleteNodes(browserHost().writes, [root])}>
            {deletes.label}
          </Button>
        )}
      </span>
    </>
  );
}

export function TrashBar({ id, root }: { readonly id: string; readonly root: string | null }) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2 px-4 text-label">
      {root === null ? <EmptyTrash /> : <InTrash id={id} root={root} />}
    </div>
  );
}
