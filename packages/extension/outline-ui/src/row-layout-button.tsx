import { typeRefsOf, SYSTEM_IDS } from "@kb/model";
import { OUTLINE_POINT_DEFINITIONS } from "@kb/outline";
import { useEffect, useSyncExternalStore } from "react";
import { Button, subscribePath, replacePath, useGraphRead, useFieldWrite } from "@kb/ui-sdk";
import { startLayout } from "./row-layout-session";
import { familyId, layoutFields } from "./row-layout";

const atEditor = () => {
  const { pathname, search, hash } = window.location;
  return pathname + search + hash === OUTLINE_POINT_DEFINITIONS.rowPart.spec.about.arrange;
};

export function LayoutButton({ nodeId }: { nodeId: string }) {
  const { schema } = useGraphRead();
  const { readOnly } = useFieldWrite(nodeId, layoutFields.rows, schema);
  const linked = useSyncExternalStore(subscribePath, atEditor, () => false) && nodeId === familyId;
  useEffect(() => {
    if (!linked || readOnly) return;
    replacePath(window.location.pathname + window.location.hash);
    startLayout();
  }, [linked, readOnly]);
  return (
    <Button disabled={readOnly} onClick={() => startLayout(nodeId)}>
      {typeRefsOf(schema.get(nodeId)).includes(SYSTEM_IDS.field) ? "Arrange field" : "Arrange rows"}
    </Button>
  );
}
