import { Suspense, useState, type ComponentType, type ReactNode } from "react";
import { IconButton, iconOf, ViewErrorBoundary, type IconName, type OutlineNode } from "@kb/ui-sdk";
import type { LayoutPart, Place } from "./row-layout";
import type { RowPart } from "./row-plan";
import { useSeen } from "./use-seen";

interface Subject {
  readonly row: OutlineNode;
  readonly place: Place;
  readonly locked: boolean;
}

type Form =
  | { readonly text: string | ((subject: Subject) => string | null) }
  | { readonly icon: IconName; readonly action: (subject: Subject) => void | Promise<void> }
  | { readonly Component: ComponentType<Subject> };

export type OfferedPart = RowPart | (Pick<LayoutPart, "label" | "places" | "when"> & Form);

interface DrawingProps {
  children: ReactNode;
  args: Parameters<RowPart["draw"]>;
}

export function Action({
  part,
  subject,
}: {
  part: OfferedPart & Extract<Form, { icon: IconName }>;
  subject: Subject;
}) {
  const [failure, fail] = useState<{ cause: unknown } | null>(null);
  if (failure) throw failure.cause;
  async function run() {
    try {
      await part.action(subject);
    } catch (cause) {
      fail({ cause });
    }
  }
  return (
    <IconButton
      size="md"
      icon={iconOf(part.label, part.icon)}
      label={part.label}
      onClick={() => void run()}
    />
  );
}

export function Custom({
  Component,
  subject,
}: {
  Component: ComponentType<Subject>;
  subject: Subject;
}) {
  const [box, seen] = useSeen("0px");
  return seen ? (
    <Component {...subject} />
  ) : (
    <span aria-hidden ref={box} className="inline-block align-top" />
  );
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
              ? "block w-full min-w-0 overflow-x-auto empty:hidden"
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
