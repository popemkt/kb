import { typeRefsOf, SYSTEM_IDS } from "@kb/model";
import { OUTLINE_POINT_DEFINITIONS } from "@kb/outline";
import { useState, useSyncExternalStore } from "react";
import {
  Button,
  lazy,
  LazyPart,
  subscribePath,
  replacePath,
  useGraphRead,
  useFieldWrite,
} from "@kb/ui-sdk";
import { familyId, layoutFields } from "./row-layout";

const LayoutEditor = lazy(() => import("./row-layout-editor"));

const atEditor = () => {
  const { pathname, search, hash } = window.location;
  return pathname + search + hash === OUTLINE_POINT_DEFINITIONS.rowPart.spec.about.arrange;
};

export function LayoutButton({ nodeId }: { nodeId: string }) {
  const { schema } = useGraphRead();
  const { readOnly } = useFieldWrite(nodeId, layoutFields.rows, schema);
  const [open, setOpen] = useState(false);
  const linked = useSyncExternalStore(subscribePath, atEditor, () => false) && nodeId === familyId;
  function close() {
    setOpen(false);
    if (linked) replacePath(window.location.pathname + window.location.hash);
  }
  return (
    <>
      <Button disabled={readOnly} onClick={() => setOpen(true)}>
        {typeRefsOf(schema.get(nodeId)).includes(SYSTEM_IDS.field)
          ? "Arrange field"
          : "Arrange rows"}
      </Button>
      {!readOnly && (open || linked) && (
        <LazyPart>
          <LayoutEditor nodeId={nodeId} onClose={close} />
        </LazyPart>
      )}
    </>
  );
}
