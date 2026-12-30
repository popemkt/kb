import { resolveOntology, ONTOLOGY_IDS } from "@kb/ontologies";
import { excludeMember, extendOntology, setDefinition } from "./writes";
import { useCallback, useEffect, useMemo, useState } from "react";
import { XIcon } from "@phosphor-icons/react";
import {
  closesCycle,
  refValuesOf,
  strValueOf,
  SYSTEM_IDS,
  nodeName,
  plainWords,
  refName,
  type RefState,
} from "@kb/model";
import {
  browserHost,
  cn,
  EdnEditor,
  MdView,
  navigate,
  NotFound,
  RefName,
  refLookOf,
  refStateIn,
  rowsOfKind,
  tagChipColors,
  tagColorOf,
  tagPalette,
  useAnswered,
  useSchema,
  useFollow,
  nodeTarget,
  useWireNodes,
  IconButton,
  Reveal,
} from "@kb/ui-sdk";
import { MemberRow } from "./member-row";
import { RefAddPopover } from "./ref-add-popover";
import { excludedRows, memberRows } from "./ontology-scope";

export interface OntologyPageProps {
  ontologyId: string;
}

/**
 * The ontology page — the editing experience the owner's "probably a new node
 * with a new editing experience" asked for.
 *
 * Core ships the Members tab only: the membership algebra plus the provenance
 * that makes it legible. Schema / Relations / View (r5 §1.5) are parked.
 */
export function OntologyPage({ ontologyId }: OntologyPageProps) {
  const wireNodes = useWireNodes();
  const { writes } = browserHost();

  const byId = useMemo(() => new Map(wireNodes.map((n) => [n.id, n])), [wireNodes]);
  const onto = byId.get(ontologyId);

  // Reads the whole graph, so a node the scope leaves out is still named.
  const labelFor = useCallback((id: string): string => refName(id, (ref) => byId.get(ref)), [byId]);
  const follow = useFollow();
  const schema = useSchema();
  const stateOf = (id: string): RefState => refStateIn(schema, id);

  // The scope's query is answered by the replica's engine; until it is, the
  // members read as those the tags, extends and pins give.
  const { value: resolution } = useAnswered(
    (runQuery) => resolveOntology(wireNodes, ontologyId, { runQuery }),
    [wireNodes, ontologyId],
  );

  const queryWarning = resolution.warnings
    .filter((w) => w.startsWith("onto.query"))
    .map((w) => plainWords(w, (ref) => byId.get(ref)))[0];

  const members = useMemo(() => memberRows(resolution, labelFor), [resolution, labelFor]);
  const excluded = useMemo(() => excludedRows(resolution, labelFor), [resolution, labelFor]);

  const includeTags = onto ? refValuesOf(onto, ONTOLOGY_IDS.ontoIncludeField) : [];
  const extendsIds = onto ? refValuesOf(onto, ONTOLOGY_IDS.ontoExtendsField) : [];
  const closure = onto
    ? strValueOf(onto, ONTOLOGY_IDS.ontoClosureField) === "descendants"
      ? "descendants"
      : "none"
    : "none";
  const storedQuery = onto ? (strValueOf(onto, ONTOLOGY_IDS.ontoQueryField) ?? "") : "";

  const tagCandidates = useMemo(() => {
    const taken = new Set(includeTags);
    return rowsOfKind(schema, SYSTEM_IDS.tag)
      .map((n) => ({
        id: n.id,
        label: nodeName(n.id, (ref) => byId.get(ref)),
        note: taken.has(n.id) ? "included" : undefined,
        disabled: taken.has(n.id),
      }))
      .toSorted((a, b) => a.label.localeCompare(b.label));
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- joined-key is a stable primitive dep for a fresh-array input; depends on the array's contents, not its identity
  }, [schema, includeTags.join(",")]);

  const ontologyCandidates = useMemo(() => {
    const taken = new Set(extendsIds);
    return rowsOfKind(schema, ONTOLOGY_IDS.ontologyTag)
      .filter((n) => n.id !== ontologyId)
      .map((n) => {
        const cycles = closesCycle(
          (id) => byId.get(id),
          ONTOLOGY_IDS.ontoExtendsField,
          ontologyId,
          n.id,
        );
        return {
          id: n.id,
          label: nodeName(n.id, (ref) => byId.get(ref)),
          note: taken.has(n.id) ? "extended" : cycles ? "would cycle" : undefined,
          disabled: taken.has(n.id) || cycles,
        };
      })
      .toSorted((a, b) => a.label.localeCompare(b.label));
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- joined-key is a stable primitive dep for a fresh-array input; depends on the array's contents, not its identity
  }, [schema, byId, ontologyId, extendsIds.join(",")]);

  if (!onto) {
    return (
      <NotFound what="Ontology" id={ontologyId} back={{ label: "All ontologies", path: "/o" }} />
    );
  }

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-5 px-4 py-6">
      <OntologyTitle id={ontologyId} text={onto.text} />

      <section className="flex flex-col gap-2">
        <DefinitionRow label="include">
          {includeTags.length === 0 ? (
            <EmptyHint>no tags yet</EmptyHint>
          ) : (
            includeTags.map((tagId) => (
              <Chip
                key={tagId}
                mark="#"
                name={labelFor(tagId)}
                state={stateOf(tagId)}
                color={tagColorOf(tagId, tagPalette(wireNodes))}
                onRemove={() =>
                  void writes.removeProp(ontologyId, ONTOLOGY_IDS.ontoIncludeField, {
                    t: "ref",
                    v: tagId,
                  })
                }
                removeLabel={`Remove include ${labelFor(tagId)}`}
              />
            ))
          )}
          <RefAddPopover
            trigger="tag"
            title="Include tag"
            candidates={tagCandidates}
            emptyHint="No tags defined yet"
            onPick={(id) =>
              void writes.updateProp(ontologyId, ONTOLOGY_IDS.ontoIncludeField, { t: "ref", v: id })
            }
          />
        </DefinitionRow>

        <DefinitionRow label="extends">
          {extendsIds.length === 0 ? (
            <EmptyHint>no parents</EmptyHint>
          ) : (
            extendsIds.map((parentId) => (
              <Chip
                key={parentId}
                mark="⬡ "
                name={labelFor(parentId)}
                state={stateOf(parentId)}
                onRemove={() =>
                  void writes.removeProp(ontologyId, ONTOLOGY_IDS.ontoExtendsField, {
                    t: "ref",
                    v: parentId,
                  })
                }
                removeLabel={`Remove extends ${labelFor(parentId)}`}
              />
            ))
          )}
          <RefAddPopover
            trigger="ontology"
            title="Extend ontology"
            candidates={ontologyCandidates}
            emptyHint="No other ontologies yet"
            onPick={(id) => void extendOntology(ontologyId, id)}
          />
        </DefinitionRow>

        <DefinitionRow label="query" align="start">
          {/* Parameter-free EDN only: the client datalog runner takes no inputs,
              so an ontology's query cannot be parameterised (r5 §0.1). */}
          <EdnEditor
            value={storedQuery}
            label="Ontology query (EDN)"
            placeholder="[:find ?id :where …]  — parameter-free EDN"
            warning={queryWarning}
            onCommit={(text) =>
              void setDefinition(ontologyId, ONTOLOGY_IDS.ontoQueryField, text.trim())
            }
          />
        </DefinitionRow>

        <DefinitionRow label="closure">
          <Segmented
            options={[
              { key: "none", label: "none" },
              { key: "descendants", label: "descendants" },
            ]}
            value={closure}
            onChange={(v) =>
              void setDefinition(ontologyId, ONTOLOGY_IDS.ontoClosureField, v === "none" ? "" : v)
            }
          />
        </DefinitionRow>
      </section>

      {resolution.warnings.length > 0 ? (
        <ul
          className="flex flex-col gap-0.5 rounded-md border border-warning/25 bg-warning/[0.06] px-2.5 py-1.5"
          data-ontology-page-warnings="true"
        >
          {resolution.warnings.map((w) => (
            <li key={w} className="text-label text-warning">
              <MdView text={w} className="text-label" onFollow={follow} refs={refLookOf(schema)} />
            </li>
          ))}
        </ul>
      ) : null}

      <section>
        <SectionTitle count={members.length}>Members</SectionTitle>
        {members.length === 0 ? (
          <p className="px-1.5 py-1 text-meta text-faint-foreground">
            Nothing here yet. Include a tag, extend another ontology, or pin nodes from the outline.
          </p>
        ) : (
          <div className="flex flex-col">
            {members.map((row) => (
              <MemberRow
                key={row.id}
                row={row}
                labelOf={labelFor}
                onOpen={(id) => {
                  navigate("/");
                  follow(nodeTarget(id), "reveal");
                }}
                onPin={(id) =>
                  void writes.updateProp(ontologyId, ONTOLOGY_IDS.ontoMemberField, {
                    t: "ref",
                    v: id,
                  })
                }
                onUnpin={(id) =>
                  void writes.removeProp(ontologyId, ONTOLOGY_IDS.ontoMemberField, {
                    t: "ref",
                    v: id,
                  })
                }
                onExclude={(id) => void excludeMember(ontologyId, id)}
              />
            ))}
          </div>
        )}
      </section>

      {excluded.length > 0 ? (
        <section>
          <SectionTitle count={excluded.length}>Excluded</SectionTitle>
          <div className="flex flex-col">
            {excluded.map((row) => (
              <MemberRow
                key={row.id}
                row={row}
                labelOf={labelFor}
                excluded
                onRestore={(id) =>
                  void writes.removeProp(ontologyId, ONTOLOGY_IDS.ontoExcludeField, {
                    t: "ref",
                    v: id,
                  })
                }
              />
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}

// ── pieces ─────────────────────────────────────────────────────────────────

/**
 * Inline rename. An ontology is minted as "New ontology" and named here — the
 * page you land on after creating one has to be the place you can name it.
 */
function OntologyTitle({ id, text }: { id: string; text: string }) {
  const [draft, setDraft] = useState(text);
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    if (!editing) setDraft(text);
  }, [text, editing]);

  return (
    <div className="flex items-center gap-2">
      <span aria-hidden className="text-ui text-mark-foreground">
        ⬡
      </span>
      <input
        value={draft}
        aria-label="Ontology name"
        placeholder="Untitled ontology"
        spellCheck={false}
        className="min-w-0 flex-1 rounded-md bg-transparent px-1 py-0.5 text-title font-medium text-foreground outline-none placeholder:text-faint-foreground hover:bg-foreground/[0.03] focus:bg-foreground/[0.04]"
        onFocus={() => setEditing(true)}
        onChange={(e) => {
          setDraft(e.target.value);
          void browserHost().writes.updateNodeContent(id, e.target.value);
        }}
        onBlur={() => setEditing(false)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            setDraft(text);
            void browserHost().writes.updateNodeContent(id, text);
            e.currentTarget.blur();
            return;
          }
          if (e.key === "Enter") {
            e.preventDefault();
            e.currentTarget.blur();
          }
        }}
      />
    </div>
  );
}

function DefinitionRow({
  label,
  children,
  align = "center",
}: {
  label: string;
  children: React.ReactNode;
  align?: "center" | "start";
}) {
  return (
    <div className={cn("flex gap-3", align === "center" ? "items-center" : "items-start")}>
      <span
        className={cn(
          "w-16 shrink-0 text-label kb-label text-faint-foreground",
          align === "start" && "pt-1",
        )}
      >
        {label}
      </span>
      {/* To a finger, far enough apart that a chip's × has its own press. */}
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 pointer-coarse:gap-x-3">
        {children}
      </div>
    </div>
  );
}

function EmptyHint({ children }: { children: React.ReactNode }) {
  return <span className="text-label text-faint-foreground">{children}</span>;
}

function Chip({
  mark,
  name,
  state,
  color = "",
  onRemove,
  removeLabel,
}: {
  /** What says what kind of node it names. */
  mark: string;
  name: string;
  state: RefState;
  color?: string;
  onRemove: () => void;
  removeLabel: string;
}) {
  return (
    <span
      className="group/chip inline-flex h-[18px] max-w-full items-center gap-0.5 rounded-sm px-1.5 text-label font-medium leading-[18px]"
      style={tagChipColors(color)}
    >
      <span className="truncate">
        {mark}
        <RefName name={name} state={state} />
      </span>
      {/* Into the chip's own end padding, so the chip is no wider for a button of the shared size. */}
      <Reveal by="chip" touch="rest" className="-mr-1.5 shrink-0">
        <IconButton icon={XIcon} label={removeLabel} onClick={onRemove} />
      </Reveal>
    </span>
  );
}

function SectionTitle({ children, count }: { children: React.ReactNode; count: number }) {
  return (
    <h2 className="mb-1 flex items-center gap-1.5 px-1.5 text-label font-medium kb-label text-faint-foreground">
      {children}
      <span className="font-normal normal-case tracking-normal text-faint-foreground">{count}</span>
    </h2>
  );
}

function Segmented<T extends string>({
  options,
  value,
  onChange,
}: {
  options: Array<{ key: T; label: string }>;
  value: T;
  onChange: (key: T) => void;
}) {
  return (
    <div className="flex items-center gap-0.5 rounded-md bg-foreground/[0.04] p-0.5">
      {options.map((o) => (
        <button
          key={o.key}
          type="button"
          aria-pressed={o.key === value}
          className={cn(
            "rounded-sm px-2 py-0.5 text-label font-medium transition-colors duration-100",
            o.key === value
              ? "bg-background text-foreground shadow-raised"
              : "text-faint-foreground hover:text-muted-foreground",
          )}
          onClick={() => onChange(o.key)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
