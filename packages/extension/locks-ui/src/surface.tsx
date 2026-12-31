import { lazy, LazyPart } from "@kb/ui-sdk";
import { close, useTarget } from "./read";

const Details = lazy(() => import("./details"));
export function Surface() {
  const target = useTarget();
  return (
    target && (
      <LazyPart onAway={close}>
        <Details target={target} close={close} />
      </LazyPart>
    )
  );
}
