import { Button, type NodeSectionProps } from "@kb/ui-sdk";
import { openTemplate, update } from "./template";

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
