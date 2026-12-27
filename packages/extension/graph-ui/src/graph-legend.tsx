import { useEffect, useMemo, useState } from "react";
import { FunnelIcon, XIcon } from "@phosphor-icons/react";
import type { RefState } from "@kb/model";
import { cn, RefName, STAGE_CHROME } from "@kb/ui-sdk";
import type { LensNode } from "./graph-lens";

interface GraphLegendProps {
  nodes: LensNode[];
  /** The graph's frame is compact (`compactStage`): the legend stands folded until it is opened. */
  compact: boolean;
  onFilterChange: (ids: Set<string> | null) => void;
}

interface TagBucket {
  key: string;
  tag: string;
  state: RefState;
  color: string;
  nodeIds: string[];
}

export function GraphLegend({ nodes, compact, onFilterChange }: GraphLegendProps) {
  // The fold a person chose holds however the frame is sized; one they never touched follows it.
  const [chosen, setChosen] = useState<boolean | null>(null);
  const collapsed = chosen ?? compact;
  const [activeFilters, setActiveFilters] = useState<Set<string>>(new Set());

  const buckets = useMemo(() => {
    const map = new Map<string, { label: string; state: RefState; color: string; ids: string[] }>();
    for (const node of nodes) {
      const [first] = node.tags;
      const tag = node.colorLabel ?? first?.name ?? "untagged";
      const key = node.colorKey ?? first?.id ?? tag;
      const state = node.colorState ?? "live";
      let entry = map.get(key);
      if (!entry) {
        entry = { label: tag, state, color: node.color, ids: [] };
        map.set(key, entry);
      }
      entry.ids.push(node.id);
    }
    const result: TagBucket[] = [];
    for (const [key, { label, state, color, ids }] of map) {
      result.push({ key, tag: label, state, color, nodeIds: ids });
    }
    return result.toSorted((a, b) => b.nodeIds.length - a.nodeIds.length).slice(0, 20);
  }, [nodes]);

  const toggleFilter = (tag: string) => {
    const next = new Set(activeFilters);
    if (next.has(tag)) {
      next.delete(tag);
    } else {
      next.add(tag);
    }
    setActiveFilters(next);
  };

  // Derive membership again when live nodes change, and clear on frame remount.
  useEffect(() => {
    const available = new Set(buckets.map((bucket) => bucket.key));
    if ([...activeFilters].some((key) => !available.has(key))) {
      setActiveFilters(new Set([...activeFilters].filter((key) => available.has(key))));
      return;
    }
    if (!activeFilters.size) {
      onFilterChange(null);
      return;
    }
    const ids = new Set(nodes.map((node) => node.id));
    for (const bucket of buckets)
      if (activeFilters.has(bucket.key)) {
        for (const id of bucket.nodeIds) ids.delete(id);
      }
    onFilterChange(ids);
  }, [activeFilters, buckets, nodes, onFilterChange]);

  const clearFilters = () => {
    setActiveFilters(new Set());
    onFilterChange(null);
  };

  if (buckets.length <= 1 && activeFilters.size === 0) return null;

  return (
    <div
      {...STAGE_CHROME}
      className="mr-auto flex max-h-full flex-col rounded-lg border border-foreground/8 bg-popover shadow-floating"
    >
      <button
        type="button"
        className="flex items-center gap-1.5 px-2.5 py-1.5 text-label font-medium text-muted-foreground hover:text-foreground"
        onClick={() => setChosen(!collapsed)}
        aria-label={collapsed ? "Expand legend" : "Collapse legend"}
      >
        <FunnelIcon size={12} />
        <span>Legend</span>
        {activeFilters.size > 0 && (
          <span className="rounded-xs bg-foreground/[0.08] px-1 text-caption">
            {activeFilters.size}
          </span>
        )}
      </button>
      {!collapsed && (
        <div className="flex min-h-0 max-h-72 flex-col gap-0.5 overflow-y-auto px-1 pb-1.5">
          {activeFilters.size > 0 && (
            <button
              type="button"
              className="flex items-center gap-1 rounded-xs px-1.5 py-0.5 text-caption text-faint-foreground hover:bg-foreground/5"
              onClick={clearFilters}
            >
              <XIcon size={10} /> Clear filters
            </button>
          )}
          {buckets.map((b) => (
            <button
              key={b.key}
              type="button"
              className={cn(
                "flex items-center gap-1.5 rounded-xs px-1.5 py-0.5 text-left text-label transition-colors hover:bg-foreground/5",
                activeFilters.has(b.key) ? "text-faint-foreground" : "text-muted-foreground",
              )}
              aria-pressed={activeFilters.has(b.key)}
              title={activeFilters.has(b.key) ? `Restore ${b.tag}` : `Dim ${b.tag}`}
              onClick={() => toggleFilter(b.key)}
            >
              <span
                className="h-2.5 w-2.5 shrink-0 rounded-full"
                style={{ backgroundColor: b.color }}
              />
              <RefName className="truncate max-w-[120px]" name={b.tag} state={b.state} />
              <span className="ml-auto text-caption text-faint-foreground">{b.nodeIds.length}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
