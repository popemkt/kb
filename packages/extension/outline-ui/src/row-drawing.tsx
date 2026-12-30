import { Suspense, useState, type ReactNode } from "react";
import { IconButton, ViewErrorBoundary } from "@kb/ui-sdk";
import type { Button } from "./installed-part";
import type { RowPart } from "./row-plan";
import { useSeen } from "./use-seen";

interface DrawingProps {
  children: ReactNode;
  args: Parameters<RowPart["draw"]>;
}

export function Action({ label, icon, run }: Button) {
  const [failure, fail] = useState<{ cause: unknown } | null>(null);
  if (failure) throw failure.cause;
  async function press() {
    try {
      await run();
    } catch (cause) {
      fail({ cause });
    }
  }
  return <IconButton size="md" icon={icon} label={label} onClick={() => void press()} />;
}

export function OnScreen({ children }: { children: ReactNode }) {
  const [box, seen] = useSeen("0px");
  return seen ? children : <span aria-hidden ref={box} className="inline-block align-top" />;
}

export function RowDrawing({ children, args }: DrawingProps) {
  const [{ shown }, , place, mark] = args;
  const block = place === "under" || place === "below";
  return (
    <ViewErrorBoundary fallback={null} resetKey={shown.id}>
      <Suspense fallback={null}>
        <span
          {...mark}
          className={
            block
              ? "block w-full min-w-0 overflow-x-auto contain-paint empty:hidden"
              : "inline-block max-h-(--kb-text-line) max-w-40 overflow-hidden align-top whitespace-nowrap contain-paint empty:hidden"
          }
          onClick={(event) => event.stopPropagation()}
        >
          {children}
        </span>
      </Suspense>
    </ViewErrorBoundary>
  );
}
