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
  followToPage,
  nameIn,
  restoreNodes,
  textOr,
  useGraphRead,
  useOpenNode,
} from "@kb/ui-sdk";

/** As tall as the bar to a finger. */
const TALL = "pointer-coarse:h-8";

/** Every node that is in Trash by itself, as the page holds it when it is asked. */
const everyRoot = () => browserHost().schema().get(SYSTEM_IDS.trash)?.children ?? [];

function EmptyTrash() {
  return (
    <Button
      variant="ghost"
      className={`ml-auto ${TALL}`}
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
      <span className="ml-auto flex shrink-0 items-center gap-1">
        <Button
          variant="ghost"
          className={TALL}
          title={`Restore ${name}`}
          onClick={() => {
            // The page stays, and the button it was pressed on goes with the bar.
            followToPage();
            void restoreNodes(browserHost().writes, [root]);
          }}
        >
          Restore
        </Button>
        {id === root && (
          <Button
            variant="ghost"
            className={TALL}
            onClick={() => void deleteNodes(browserHost().writes, [root])}
          >
            Delete for good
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
