/**
 * The first row of an outline while the node that holds it is being made: a
 * line to type in from the press on, on the same place. So what is typed or
 * pasted meanwhile is the row's, and a person who goes elsewhere is left there.
 */
import type { Ref } from "react";
import { AddLine, type Ingested, ingestedOf } from "@kb/ui-sdk";

/** What a draft line was given, read once the row is there. */
export interface Draft {
  readonly text: string;
  /** A paste that is more than words of the line: the row takes it as any row does. */
  readonly pasted: Ingested | null;
}

/** The clipboard types of plain words. */
const WORDS: ReadonlySet<string> = new Set(["text/plain", "text/html"]);

export function DraftLine({
  input,
  label,
  onDraft,
}: {
  readonly input: Ref<HTMLInputElement>;
  readonly label: string;
  readonly onDraft: (given: Partial<Draft>) => void;
}) {
  return (
    <AddLine
      text={
        <input
          ref={input}
          aria-label={label}
          className="block w-full bg-transparent text-foreground outline-none"
          onChange={(e) => onDraft({ text: e.target.value })}
          onPaste={(e) => {
            const pasted = ingestedOf("paste", e.clipboardData);
            if (!pasted.text.includes("\n") && pasted.types.every((type) => WORDS.has(type)))
              return;
            e.preventDefault();
            onDraft({ pasted });
          }}
          onKeyDown={(e) => {
            if (e.key !== "Enter" && e.key !== "Escape") return;
            e.preventDefault();
            e.stopPropagation();
            if (e.key === "Escape") e.currentTarget.blur();
          }}
        />
      }
    />
  );
}
