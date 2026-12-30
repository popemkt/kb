import { Suspense, useState, type ComponentType } from "react";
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
  part: OfferedPart;
  args: Parameters<RowPart["draw"]>;
}

function Action({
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

function subjectOf([{ shown, locked }, , place]: DrawingProps["args"]): Subject {
  return { row: shown, place, locked };
}

function Custom({ part, args }: DrawingProps) {
  const [box, seen] = useSeen("0px");
  if (!seen) return <span aria-hidden ref={box} className="inline-block align-top" />;
  if ("Component" in part) return <part.Component {...subjectOf(args)} />;
  return "draw" in part ? part.draw(...args) : null;
}

function Drawing({ part, args }: DrawingProps) {
  const [, , place, mark] = args;
  const block = place === "under" || place === "below";
  function content() {
    if ("text" in part)
      return typeof part.text === "string" ? part.text : part.text(subjectOf(args));
    if ("action" in part) return <Action part={part} subject={subjectOf(args)} />;
    return <Custom part={part} args={args} />;
  }
  return (
    <span
      {...mark}
      className={
        block
          ? "block w-full min-w-0 overflow-x-auto empty:hidden"
          : "inline-block max-h-(--kb-text-line) max-w-40 overflow-hidden align-top whitespace-nowrap contain-paint empty:hidden"
      }
      onClick={(event) => event.stopPropagation()}
    >
      {content()}
    </span>
  );
}

export function RowDrawing({ part, args }: DrawingProps) {
  return (
    <ViewErrorBoundary fallback={null} resetKey={args[0].shown.id}>
      <Suspense fallback={null}>
        <Drawing part={part} args={args} />
      </Suspense>
    </ViewErrorBoundary>
  );
}
