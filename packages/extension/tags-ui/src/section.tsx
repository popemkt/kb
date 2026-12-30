import { Button, Dialog, type NodeSectionProps } from "@kb/ui-sdk";
import { openTemplate, update, usePreview } from "./template";

export function TemplateSection({ id }: NodeSectionProps) {
  return (
    <div className="flex gap-2">
      <Button onClick={() => void openTemplate(id)}>Open template</Button>
      <Button variant="ghost" onClick={() => void update({ tag: id })}>
        Update
      </Button>
    </div>
  );
}

const close = () => usePreview.setState(null);

export function PreviewDialog() {
  const preview = usePreview();
  if (!preview) return null;
  return (
    <Dialog
      title="Update from template"
      onClose={close}
      actions={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button
            variant="primary"
            onClick={() => {
              close();
              void preview.apply();
            }}
          >
            Update
          </Button>
        </>
      }
    >
      {preview.question}
    </Dialog>
  );
}
