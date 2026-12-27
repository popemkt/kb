import { SYSTEM_IDS } from "@kb/model";
import { deferred, useGraphRead } from "@kb/ui-sdk";

/** Its height is held from the start, so its buttons arriving move no page down. */
const TrashBar = deferred(() => import("./trash-bar").then((m) => m.TrashBar), {
  frame: "flex h-9 shrink-0 border-b border-foreground/[0.06] bg-foreground/[0.015]",
});

/** The bar over a pane whose page is `id`, in Trash or Trash itself (DESIGN-UI.md → Trash); none over any other. */
export function PaneTrash({ id }: { readonly id: string }) {
  const { schema } = useGraphRead();
  const root = schema.trashRootOf(id) ?? null;
  const holds = id === SYSTEM_IDS.trash && (schema.get(id)?.children.length ?? 0) > 0;
  return root === null && !holds ? null : <TrashBar id={id} root={root} />;
}
