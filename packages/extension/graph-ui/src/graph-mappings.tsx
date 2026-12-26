import { useMemo } from "react";
import { Checkbox, EnumSelect, useWireNodes } from "@kb/ui-sdk";
import { SYSTEM_IDS } from "@kb/model";
import { graphBindingOptions, type GraphBindingOption } from "./graph-bindings";
import {
  isEdgeKind,
  sourceValue,
  type LensPerspective,
  TreeView,
  TreemapView,
  type GraphChannel,
  GRAPH_IDS,
  GRAPH_SOURCE_FIELD_KINDS,
  type GraphSourceField,
  type GraphSourceKind,
} from "@kb/graph";
import type { WireNode } from "@kb/contracts";
import { setLensEdgeKinds, setLensProp } from "./lens-writes";
import { useRenderer } from "./use-renderers";

/**
 * "Which options does this lens field accept?" — asked by field, because that
 * is the question every call site here actually has.
 *
 * The answer is `GRAPH_SOURCE_FIELD_KINDS`, the same map the seed turns into
 * that field's `targetQuery`. Naming the four kinds in this panel instead
 * would be its own copy of that map, free to disagree with the picker's.
 * Memoized per kind because two channels (color, group) select the same one.
 */
function sourceOptionsByField(
  nodes: WireNode[],
): (field: GraphSourceField) => GraphBindingOption[] {
  const byKind = new Map<GraphSourceKind, GraphBindingOption[]>();
  return (field) => {
    const kind = GRAPH_SOURCE_FIELD_KINDS[field];
    const cached = byKind.get(kind);
    if (cached !== undefined) return cached;
    const computed = graphBindingOptions(nodes, kind);
    byKind.set(kind, computed);
    return computed;
  };
}

/** A channel is a lens field plus how this panel presents it — nothing more. */
const CHANNELS: Record<
  Exclude<GraphChannel, "relationships">,
  {
    label: string;
    field: GraphSourceField;
    key: "colorBy" | "sizeBy" | "clusterBy" | "labelBy";
  }
> = {
  color: { label: "Color by", field: GRAPH_IDS.lensColorByField, key: "colorBy" },
  size: { label: "Size by", field: GRAPH_IDS.lensSizeByField, key: "sizeBy" },
  group: { label: "Group by", field: GRAPH_IDS.lensClusterByField, key: "clusterBy" },
  label: { label: "Label from", field: GRAPH_IDS.lensLabelByField, key: "labelBy" },
};

export function GraphMappings({ perspective }: { perspective: LensPerspective }) {
  const nodes = useWireNodes();
  const optionsFor = useMemo(() => sourceOptionsByField(nodes), [nodes]);
  const channels = useRenderer(perspective.renderer)?.renderer.channels ?? [];
  return (
    <div className="mb-3 space-y-3 border-b border-border pb-3">
      <p className="text-label text-faint-foreground">
        Map the same graph through different relationships and fields.
      </p>
      {channels.map((channel) => {
        if (channel === "relationships")
          return (
            <fieldset key={channel} className="space-y-1">
              <legend className="mb-1 text-label text-faint-foreground">Relationships</legend>
              <div className="-m-0.75 max-h-32 space-y-1 overflow-y-auto p-0.75">
                {optionsFor(GRAPH_IDS.lensEdgeKindsField).map((option) => (
                  <label key={option.value} className="flex items-center gap-2 text-meta leading-4">
                    <Checkbox
                      checked={perspective.edgeKinds.some((k) => k === option.value)}
                      onChange={(on) => {
                        const next = on
                          ? [...perspective.edgeKinds, option.value]
                          : perspective.edgeKinds.filter((k) => k !== option.value);
                        void setLensEdgeKinds(perspective.id, next.filter(isEdgeKind));
                      }}
                    />
                    {option.label}
                  </label>
                ))}
              </div>
              {perspective.renderer === TreeView.option ? (
                <p className="pt-1 text-caption text-faint-foreground">
                  A spanning tree shows each node once, including cyclic relationships.
                </p>
              ) : null}
            </fieldset>
          );
        const config = CHANNELS[channel];
        const current = perspective[config.key] ?? "text";
        const listed = optionsFor(config.field);
        const label =
          channel === "size" && perspective.renderer === TreemapView.option
            ? "Area by"
            : config.label;
        return (
          <label key={channel} className="block text-label text-faint-foreground">
            {label}
            <EnumSelect
              label={label}
              className="mt-1 w-full rounded-xs border border-border bg-popover px-1.5 py-1 text-meta leading-4 text-foreground"
              value={current}
              options={
                listed.some((o) => o.value === current)
                  ? listed
                  : [...listed, { value: current, label: `Current: ${current}` }]
              }
              onChange={(source) =>
                void setLensProp(perspective.id, config.field, sourceValue(source))
              }
            />
          </label>
        );
      })}
      <label className="block text-label text-faint-foreground">
        Node query (Datalog)
        <textarea
          key={perspective.id + perspective.query}
          aria-label="Node query"
          defaultValue={perspective.query}
          placeholder="All nodes"
          className="mt-1 block w-full rounded-xs border border-border bg-transparent p-1.5 font-mono text-label text-foreground"
          onBlur={(e) => {
            if (e.target.value !== perspective.query)
              void setLensProp(perspective.id, SYSTEM_IDS.lensQueryField, {
                t: "str",
                v: e.target.value,
              });
          }}
        />
      </label>
      <label className="flex items-center justify-between text-label text-faint-foreground">
        Node limit
        <input
          key={perspective.id + perspective.maxNodes}
          type="number"
          aria-label="Node limit"
          min={1}
          defaultValue={perspective.maxNodes}
          className="w-20 rounded-xs border border-border bg-transparent px-1.5 py-1 text-meta leading-4 text-foreground"
          onBlur={(e) => {
            const v = Number(e.target.value);
            if (Number.isFinite(v) && v >= 1 && v !== perspective.maxNodes)
              void setLensProp(perspective.id, GRAPH_IDS.lensMaxNodesField, {
                t: "num",
                v: Math.floor(v),
              });
          }}
        />
      </label>
    </div>
  );
}
