import { nodeName } from "@kb/model";
import { useMemo, useState } from "react";
import { Bullet, navigate, NodeRow, useGraphRead, WorkspaceState } from "@kb/ui-sdk";
import { createCanvasNode, listCanvasNodes } from "./canvas-api";
import { canvasPath } from "./routes";

export function CanvasListPage() {
  const graph = useGraphRead();
  const canvases = useMemo(() => listCanvasNodes(graph), [graph]);
  const [busy, setBusy] = useState(false);

  const onNew = async () => {
    setBusy(true);
    try {
      const id = await createCanvasNode();
      if (id !== null) navigate(canvasPath({ id }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl px-4 py-6">
      <div className="mb-4 flex items-center justify-between">
        <div>
          <button
            type="button"
            className="mb-1 text-meta text-faint-foreground hover:text-muted-foreground"
            onClick={() => navigate("/")}
          >
            ← outline
          </button>
          <h2 className="text-ui font-medium text-foreground">Canvases</h2>
        </div>
        <button
          type="button"
          disabled={busy}
          className="rounded-md border border-border px-3 py-1.5 text-meta text-muted-foreground hover:bg-foreground/5 disabled:opacity-50"
          onClick={() => void onNew()}
        >
          New canvas
        </button>
      </div>

      {canvases.length === 0 ? (
        <WorkspaceState
          title="Room for a little possibility"
          description="Create a canvas to spread out your nodes, sketch an idea, or follow a connection."
        />
      ) : (
        <div className="flex flex-col gap-0.5">
          {canvases.map((n) => (
            <button
              key={n.id}
              type="button"
              className="w-full rounded-md text-left hover:bg-foreground/[0.03]"
              onClick={() => navigate(canvasPath({ id: n.id }))}
            >
              <NodeRow
                depth={0}
                nodeId={n.id}
                // The name's line is the glyph column's height, so it is level with the mark before it.
                className="leading-6"
                bullet={
                  <Bullet
                    node={n}
                    onClick={(e) => {
                      e.stopPropagation();
                      navigate(canvasPath({ id: n.id }));
                    }}
                  />
                }
                content={
                  <span className="truncate text-ui text-foreground">
                    {nodeName(n.id, (id) => graph.outline.get(id)) || "Untitled canvas"}
                  </span>
                }
              />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
