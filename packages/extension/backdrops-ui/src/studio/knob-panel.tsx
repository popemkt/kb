/**
 * The studio's knob panel: a backdrop's knobs and its variant's, drawn with
 * the one knob control (`KnobControl`), as the lab's info card draws a
 * study's, each with a reset to its default. The values are the nodes'
 * (`knobValues`): what the panel writes is what every page head shows.
 */
import { useState } from "react";
import { ArrowCounterClockwiseIcon, CaretDownIcon, CaretRightIcon } from "@phosphor-icons/react";
import { knobFieldId, knobValues } from "@kb/appearance";
import type { KbNode, Knob, KnobValue, NodeId } from "@kb/model";
import { KnobControl, useNode, useNodes } from "@kb/ui-sdk";
import { useKnobDrafts } from "./knob-writes";

/** A run of knobs and the node that holds their values: a backdrop's own, or its variant's. */
export interface KnobGroup {
  readonly title: string;
  readonly holder: NodeId;
  readonly knobs: readonly Knob[];
}

type Drafts = ReturnType<typeof useKnobDrafts>;

/**
 * Whether `field` on `holder` holds a value of its own: one stored, or one
 * moved and not yet stored (a draft). A knob's reset and the panel's reset
 * all read this one answer.
 */
function holds(
  props: KbNode["props"] | undefined,
  drafts: Drafts["drafts"],
  field: NodeId,
): boolean {
  return props?.[field] !== undefined || field in drafts;
}

function ResetButton({
  label,
  held,
  onReset,
}: {
  label: string;
  held: boolean;
  onReset: () => void;
}) {
  return (
    <button
      type="button"
      className="rounded-sm p-0.5 text-foreground/45 hover:text-foreground/80 focus-visible:outline focus-visible:outline-primary disabled:opacity-0"
      aria-label={`Reset ${label} to its default`}
      title="Reset to default"
      disabled={!held}
      onClick={onReset}
    >
      <ArrowCounterClockwiseIcon size={12} aria-hidden="true" />
    </button>
  );
}

function GroupRows({ group, drafts }: { group: KnobGroup; drafts: Drafts }) {
  const props = useNode(group.holder)?.props;
  const values = knobValues(group.knobs, group.holder, props);
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="mb-1 text-label font-medium text-foreground/45">{group.title}</legend>
      {group.knobs.map((knob) => {
        const field = knobFieldId(group.holder, knob.id);
        const draft: KnobValue | undefined = drafts.drafts[field];
        return (
          <div key={knob.id} className="flex items-center gap-1" data-knob={knob.id}>
            <div className="min-w-0 flex-1">
              <KnobControl
                knob={knob}
                value={draft === undefined ? values[knob.id] : draft}
                onChange={(value) => drafts.move(group.holder, knob, value)}
                onCommit={(value) => drafts.settle(group.holder, knob, value)}
              />
            </div>
            <ResetButton
              label={knob.label}
              held={holds(props, drafts.drafts, field)}
              onReset={() => drafts.reset(group.holder, knob)}
            />
          </div>
        );
      })}
    </fieldset>
  );
}

/** Whether any of `groups`' knobs holds a value of its own (`holds`). */
function useAnyHeld(groups: readonly KnobGroup[], drafts: Drafts["drafts"]): boolean {
  const nodes = useNodes();
  return groups.some(({ holder, knobs }) =>
    knobs.some(({ id }) => holds(nodes.get(holder)?.props, drafts, knobFieldId(holder, id))),
  );
}

export function KnobPanel({ groups }: { readonly groups: readonly KnobGroup[] }) {
  const [collapsed, setCollapsed] = useState(false);
  const drafts = useKnobDrafts();
  const anyHeld = useAnyHeld(groups, drafts.drafts);
  const shown = groups.flatMap(({ holder, title, knobs }) =>
    Array.from(
      Map.groupBy(knobs, (knob) => knob.group ?? title),
      ([heading, rows]) => ({
        holder,
        title: heading,
        knobs: rows,
      }),
    ),
  );
  return (
    <section
      aria-label="Knobs"
      className="pointer-events-auto flex w-80 max-w-full flex-col gap-3 rounded-lg border border-foreground/10 bg-popover/85 p-3 text-meta shadow-floating backdrop-blur-md"
      data-studio-panel=""
    >
      <header className="flex items-center gap-1.5">
        <button
          type="button"
          className="flex flex-1 items-center gap-1.5 rounded-sm text-left font-medium text-foreground/80 hover:text-foreground focus-visible:outline focus-visible:outline-primary"
          aria-expanded={!collapsed}
          onClick={() => setCollapsed((v) => !v)}
        >
          {collapsed ? (
            <CaretRightIcon size={12} aria-hidden="true" />
          ) : (
            <CaretDownIcon size={12} aria-hidden="true" />
          )}
          <span>Knobs</span>
        </button>
        {!collapsed ? (
          <button
            type="button"
            className="rounded-sm px-1.5 text-label text-foreground/50 hover:text-foreground/80 focus-visible:outline focus-visible:outline-primary disabled:opacity-40"
            disabled={!anyHeld}
            onClick={() => {
              for (const { holder, knobs } of shown)
                for (const knob of knobs) drafts.reset(holder, knob);
            }}
          >
            Reset all
          </button>
        ) : null}
      </header>
      {collapsed ? null : (
        <>
          {shown.length === 0 ? (
            <p className="text-foreground/50">This backdrop has no knobs.</p>
          ) : (
            <div className="flex max-h-[52vh] flex-col gap-3 overflow-y-auto pr-1">
              {shown.map((group) => (
                <GroupRows key={`${group.holder}/${group.title}`} group={group} drafts={drafts} />
              ))}
            </div>
          )}
          <p className="text-label leading-snug text-foreground/40">
            Saved for every page that shows it. Agents set the same values with <code>kb set</code>.
          </p>
        </>
      )}
    </section>
  );
}
