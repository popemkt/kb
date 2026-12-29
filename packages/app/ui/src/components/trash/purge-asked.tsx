/** The question before what is in Trash is deleted for good, while it is asked (`UiState.purgeAsked`). */
import { lazy, LazyPart, toast } from "@kb/ui-sdk";
import { AWAY } from "@/lib/away";
import { useUiStore } from "@/stores/ui.store";

const PurgeDialog = lazy(() => import("./purge-dialog").then((m) => ({ default: m.PurgeDialog })));

/** The question cannot be drawn while kb is away, so it is asked no more: it would open by itself later. */
function letGo(): void {
  useUiStore.getState().askPurge(null);
  toast(AWAY);
}

export function PurgeAsked() {
  const ids = useUiStore((s) => s.purgeAsked);
  return ids === null ? null : (
    <LazyPart onAway={letGo}>
      <PurgeDialog ids={ids} />
    </LazyPart>
  );
}
