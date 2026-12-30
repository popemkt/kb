import { typeRefsOf, SYSTEM_IDS } from "@kb/model";
import { useState } from "react";
import { Button, lazy, LazyPart, useGraphRead, useFieldWrite } from "@kb/ui-sdk";
import { layoutFields } from "./row-layout";

const LayoutEditor = lazy(() => import("./row-layout-editor"));

export function LayoutButton({ nodeId }: { nodeId: string }) {
  const { schema } = useGraphRead();
  const { readOnly } = useFieldWrite(nodeId, layoutFields.rows, schema);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button disabled={readOnly} onClick={() => setOpen(true)}>
        {typeRefsOf(schema.get(nodeId)).includes(SYSTEM_IDS.field)
          ? "Arrange field"
          : "Arrange rows"}
      </Button>
      {open && (
        <LazyPart>
          <LayoutEditor nodeId={nodeId} onClose={() => setOpen(false)} />
        </LazyPart>
      )}
    </>
  );
}
