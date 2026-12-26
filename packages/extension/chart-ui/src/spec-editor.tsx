/**
 * A chart's settings, edited as what they are: its Vega-Lite spec as JSON,
 * checked as it is typed by the chart's own key (`paramsIssues`, strict, the
 * check `view.propose` makes), each issue shown at its path. Saving is the
 * caller's: it holds the view node, or makes one. It takes the keyboard as it
 * opens, Escape anywhere in it closes it, and the keyboard goes back to the
 * button that opened it; a press on the chart leaves it open, so a spec being
 * typed is not lost to a look at what it draws.
 */
// GAP [[01M4187E5QQYRD8ENHQM968EEJ]] No chart builder: a person edits the spec as JSON,
// with the query's columns named beside it; picking a mark and fields by hand
// waits on a form over the spec's encoding.
import { useMemo, useState } from "react";
import { Result } from "effect";
import { ChartView, type ChartSpec } from "@kb/chart";
import { issueText, paramsIssues } from "@kb/views";
import { Button, cn, commandKey, isCompositionKey, useFocusReturn } from "@kb/ui-sdk";

/** The spec as a person reads it: indented JSON. */
function specText(spec: ChartSpec): string {
  return JSON.stringify(spec, null, 2);
}

type Checked =
  | { readonly spec: ChartSpec; readonly issues?: undefined }
  | { readonly spec?: undefined; readonly issues: readonly string[] };

/** `text` read as a chart's spec: the spec, or every reason it is not one. */
function checkSpec(text: string): Checked {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch (err) {
    return { issues: [`not JSON: ${err instanceof Error ? err.message : String(err)}`] };
  }
  const params = paramsIssues(ChartView, { spec: parsed }, true);
  return Result.isSuccess(params)
    ? { spec: params.success.spec }
    : { issues: params.failure.map((issue) => issueText({ ...issue, path: issue.path.slice(1) })) };
}

export function SpecEditor({
  spec,
  columns,
  saving,
  onSave,
  onClose,
}: {
  readonly spec: ChartSpec;
  /** The query's column names: what the spec's fields may name. */
  readonly columns: readonly string[];
  readonly saving: boolean;
  readonly onSave: (spec: ChartSpec) => void;
  readonly onClose: () => void;
}) {
  const initial = useMemo(() => specText(spec), [spec]);
  const [text, setText] = useState(initial);
  const checked = useMemo(() => checkSpec(text), [text]);
  const changed = text !== initial;
  useFocusReturn();
  return (
    <section
      aria-label="Chart spec"
      className="flex max-h-[45%] min-h-40 shrink-0 flex-col border-t border-foreground/10 bg-card"
      data-chart-editor="true"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !isCompositionKey(event.nativeEvent)) onClose();
      }}
    >
      <div className="flex items-center gap-2 px-3 pt-2 pb-1.5">
        <p className="text-label font-medium kb-label text-faint-foreground">Vega-Lite spec</p>
        {columns.length > 0 ? (
          <p className="min-w-0 truncate text-label text-muted-foreground">
            Fields:{" "}
            {columns.map((column, i) => (
              <span key={column}>
                {i > 0 ? ", " : ""}
                <code className="font-mono text-muted-foreground">{column}</code>
              </span>
            ))}
          </p>
        ) : null}
        <div className="ml-auto flex items-center gap-1">
          <Button variant="ghost" onClick={onClose}>
            {changed ? "Discard" : "Close"}
          </Button>
          <Button
            variant="primary"
            disabled={!changed || checked.spec === undefined || saving}
            onClick={() => {
              if (checked.spec !== undefined) onSave(checked.spec);
            }}
          >
            {saving ? "Saving…" : "Save"}
          </Button>
        </div>
      </div>
      <textarea
        aria-label="Vega-Lite spec as JSON"
        aria-invalid={checked.issues !== undefined}
        autoFocus
        spellCheck={false}
        className={cn(
          "mx-3 min-h-24 flex-1 resize-none rounded-sm border bg-background p-2 font-mono text-label leading-relaxed text-foreground",
          checked.issues === undefined ? "border-foreground/10" : "border-destructive/50",
        )}
        defaultValue={initial}
        onInput={(event) => setText(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "s" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            if (changed && checked.spec !== undefined) onSave(checked.spec);
          }
        }}
      />
      <ul className="min-h-7 px-3 py-1.5 text-meta" aria-live="polite">
        {checked.issues === undefined ? (
          <li className="text-muted-foreground">
            {changed ? `A valid spec. ${commandKey("S")} saves it.` : "The spec this chart draws."}
          </li>
        ) : (
          checked.issues.map((issue) => (
            <li key={issue} className="text-destructive">
              {issue}
            </li>
          ))
        )}
      </ul>
    </section>
  );
}
