import { LazyPart, lazy } from "@kb/ui-sdk";
import { loaded, usePreview } from "./template";

export const TemplateUpdate = lazy(async () => ({ default: (await loaded()).TemplateUpdate }));

const close = () => usePreview.setState(null);

const Preview = lazy(async () => ({ default: (await loaded()).PreviewDialog }));

export function PreviewDialog() {
  const preview = usePreview();
  return (
    preview && (
      <LazyPart onAway={close}>
        <Preview {...preview} close={close} />
      </LazyPart>
    )
  );
}
