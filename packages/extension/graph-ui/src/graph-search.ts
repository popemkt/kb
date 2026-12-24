/**
 * Search in the graph (DESIGN-UI.md → Graph): which nodes a query matches,
 * in what order, and where among them the person is. The page lights the
 * matches (`onMatches`); going to one selects it (`onArrive`), and the box
 * keeps the keyboard.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { pickerRows } from "@kb/ui-sdk";

/** What search reads of a node: its name, never its id, and how connected it is. */
export interface SearchNode {
  readonly id: string;
  readonly label: string;
  readonly degree: number;
}

/**
 * The nodes whose name holds `query`, by the pickers' own ranking of a name
 * (`pickerRows`: the name itself, then one it starts, then the rest), and
 * the best connected first among equals. An empty query matches none.
 */
export function searchMatches(nodes: readonly SearchNode[], query: string): readonly string[] {
  const text = query.trim().toLowerCase();
  if (text === "") return [];
  const named = nodes
    .filter((node) => node.label.toLowerCase().includes(text))
    .toSorted((a, b) => b.degree - a.degree || (a.id < b.id ? -1 : 1));
  return pickerRows(named, { query: text }).map((row) => row.id);
}

/** The match `by` steps from `at`, round the end; from no match, the first forward or the last back. */
function matchFrom(matches: readonly string[], at: string | null, by: 1 | -1): string | undefined {
  const here = at === null ? -1 : matches.indexOf(at);
  if (here < 0) return by === 1 ? matches[0] : matches.at(-1);
  return matches[(here + by + matches.length) % matches.length];
}

/** What the box says of its matches: how many, or which of them this is; nothing of an empty query. */
export function matchCount(
  query: string,
  matches: readonly string[],
  arrived: string | null,
): string {
  if (query.trim() === "") return "";
  if (matches.length === 0) return "No match";
  if (matches.length === 1) return "1 match";
  const at = arrived === null ? -1 : matches.indexOf(arrived);
  return at < 0 ? `${matches.length} matches` : `${at + 1} of ${matches.length}`;
}

export interface GraphSearch {
  readonly open: boolean;
  readonly query: string;
  /** How many nodes match. */
  readonly found: number;
  /** {@link matchCount}. */
  readonly count: string;
  readonly inputRef: RefObject<HTMLInputElement | null>;
  /** Open the box, or give an open one the keyboard back. */
  readonly show: () => void;
  readonly type: (query: string) => void;
  /** Go to the next match (1) or the previous (-1), from the one last gone to. */
  readonly step: (by: 1 | -1) => void;
  /** Forget the query and close the box; what is selected stays selected. */
  readonly close: () => void;
}

export function useGraphSearch({
  nodes,
  enabled,
  onMatches,
  onArrive,
}: {
  readonly nodes: readonly SearchNode[];
  /** The renderer can light matches (`capabilities.search`). */
  readonly enabled: boolean;
  /** The matches, best first, whenever they change; null while nothing is searched for. */
  readonly onMatches: (ids: Set<string> | null) => void;
  readonly onArrive: (id: string) => void;
}): GraphSearch {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [arrived, setArrived] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const matches = useMemo(
    () => (enabled ? searchMatches(nodes, query) : []),
    [enabled, nodes, query],
  );
  const asked = enabled && query.trim() !== "";
  useEffect(() => onMatches(asked ? new Set(matches) : null), [asked, matches, onMatches]);

  const type = useCallback((next: string) => {
    setQuery(next);
    setArrived(null);
  }, []);
  const step = (by: 1 | -1) => {
    const next = matchFrom(matches, arrived, by);
    if (next === undefined) return;
    setArrived(next);
    onArrive(next);
  };
  return {
    open: open && enabled,
    query,
    found: matches.length,
    count: matchCount(query, matches, arrived),
    inputRef,
    show: () => {
      setOpen(true);
      inputRef.current?.focus();
    },
    type,
    step,
    close: () => {
      setOpen(false);
      type("");
    },
  };
}
