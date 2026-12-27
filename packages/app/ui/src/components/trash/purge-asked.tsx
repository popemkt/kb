/** The question before what is in Trash is deleted for good, while it is asked (`UiState.purgeAsked`). */
import { lazy, LazyPart } from "@kb/ui-sdk";
import { useUiStore } from "@/stores/ui.store";

const PurgeDialog = lazy(() => import("./purge-dialog").then((m) => ({ default: m.PurgeDialog })));

export function PurgeAsked() {
  const ids = useUiStore((s) => s.purgeAsked);
  return ids === null ? null : (
    <LazyPart>
      <PurgeDialog ids={ids} />
    </LazyPart>
  );
}
