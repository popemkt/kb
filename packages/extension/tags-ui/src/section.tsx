import {
  browserHost,
  Button,
  LazyPart,
  lazy,
  type NodeSectionProps,
  OutlineLine,
} from "@kb/ui-sdk";
import { openTemplate, update, usePreview } from "./template";

export function TemplateSection({ id }: NodeSectionProps) {
  return (
    <OutlineLine
      depth={0}
      textClassName="flex gap-2"
      text={
        <>
          {/* Hang the button's padding and border outside the text column. */}
          <Button className="-ml-[calc(--spacing(2)+1px)]" onClick={() => void openTemplate(id)}>
            Open template
          </Button>
          <Button variant="ghost" onClick={() => void update(browserHost().writes, { tag: id })}>
            Update
          </Button>
        </>
      }
    />
  );
}

const close = () => usePreview.setState(null);

const Preview = lazy(() => import("./preview"));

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
