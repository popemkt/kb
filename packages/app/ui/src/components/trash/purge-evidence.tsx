import { textOr } from "@kb/ui-sdk";
import type { TrashShown } from "@/actions/trash";

/** How many of a list are drawn before the rest are counted: few, so no list puts the next out of sight. */
const DRAWN = 5;

/** A named list of nodes, by their names, and of each what `detail` says beside it or `why` under it. */
function Names({
  label,
  part,
  nodes,
  count = nodes.length,
}: {
  /** What the list is of; none for the one the title names. */
  readonly label?: string;
  readonly part: string;
  readonly nodes: readonly {
    readonly id: string;
    readonly text: string;
    readonly detail?: string;
    readonly why?: string;
  }[];
  /** How many there are, where `nodes` are the first of them. */
  readonly count?: number;
}) {
  if (count === 0) return null;
  const drawn = nodes.slice(0, DRAWN);
  return (
    <section data-purge={part} className="min-w-0">
      {label !== undefined && (
        <h3 className="text-caption font-medium text-muted-foreground">{label}</h3>
      )}
      <ul className="text-ui text-foreground" aria-label={label ?? "Delete for good"}>
        {drawn.map(({ id, text, detail, why }) => (
          <li key={id} className="py-0.5">
            <div className="flex items-baseline gap-2">
              <span className="min-w-0 flex-1 truncate">{textOr(text, "(empty)")}</span>
              {detail !== undefined && (
                <span className="shrink-0 text-label text-muted-foreground tabular-nums">
                  {detail}
                </span>
              )}
            </div>
            {why !== undefined && <p className="text-label text-muted-foreground">{why}</p>}
          </li>
        ))}
        {count > drawn.length && (
          <li className="py-0.5 text-label text-muted-foreground">+{count - drawn.length}</li>
        )}
      </ul>
    </section>
  );
}

const nodesOf = (count: number): string => `${count} nodes`;

/**
 * What a person is shown before what is in Trash is deleted for good
 * (DESIGN-UI.md → Trash). One is known by its name and several by how many
 * nodes they are, so that is first; then who would miss them, and only then
 * the names of several.
 */
export function PurgeEvidence({
  shown: { items, referrers },
  stays,
  changed,
}: {
  readonly shown: Pick<TrashShown, "items" | "referrers">;
  readonly stays: TrashShown["items"];
  readonly changed: readonly { readonly id: string; readonly text: string }[];
}) {
  const going = items.map(({ id, text, nodes }) => ({
    id,
    text,
    ...(nodes === 1 ? {} : { detail: nodesOf(nodes) }),
  }));
  return (
    <>
      {changed.length > 0 && (
        // It is there because of an answer, so it is said as one.
        <div role="alert">
          <Names label="Changed since" part="changed" nodes={changed} />
        </div>
      )}
      {items.length > 1 ? (
        <p data-purge="count" className="text-ui text-foreground tabular-nums">
          {nodesOf(items.reduce((count, { nodes }) => count + nodes, 0))}
        </p>
      ) : (
        <Names part="items" nodes={going} />
      )}
      {referrers !== undefined && (
        <Names
          label="Still referred to by"
          part="referrers"
          nodes={referrers.first}
          count={referrers.count}
        />
      )}
      {items.length > 1 && <Names label="Goes for good" part="items" nodes={going} />}
      <Names
        label="Stays in Trash"
        part="stays"
        nodes={stays.map(({ id, text, refused }) => ({
          id,
          text,
          ...(refused === null ? {} : { why: refused }),
        }))}
      />
    </>
  );
}
