/**
 * `ext.canvas.camera.migrate` (DESIGN.md → Canvas documents → Camera): the
 * move of a canvas's camera off its document and onto the canvas view node
 * it is looked at through, run on purpose, as `views.migrate` is. A canvas
 * whose document still carries its own `camera` key gets that camera as a
 * setting of its view node (`canvasViewIdOf`), or of a new one proposed for
 * it as `view.propose` would (`planViewProposal`) when it names none, and
 * the key leaves its document in the same commit. A view node that already
 * holds a camera keeps its own. Each canvas is one planned write, landing
 * only on the state it was planned from. A camera kb cannot read stays
 * where it is, reported; a canvas with no camera is left alone, so running
 * it again writes nothing.
 */
import type { NodeIndex } from "@kb/query";
import { Effect } from "effect";
import { z } from "zod";
import {
  chosenPlace,
  GraphWrites,
  KbCtx,
  RestoredSchema,
  sayingRestored,
  type ExtensionAction,
  type KbContext,
  type Place,
} from "@kb/contracts";
import {
  CANVAS_IDS,
  CanvasView,
  LEGACY_CAMERA_KEY,
  canvasCameraProps,
  canvasViewIdOf,
  isCanvasNode,
  parseCanvasDoc,
  parseLegacyCamera,
  readCanvasCamera,
  stringifyCanvasDoc,
  type CanvasCamera,
  type CanvasDoc,
} from "@kb/canvas";
import {
  currentIso,
  IndexedNodes,
  type DomainError,
  type KbNode,
  type NodeId,
  type StoredGraph,
} from "@kb/model";
import { planViewProposal, viewsPlaceIn } from "@kb/views";

const migrateOutput = z.object({
  /** The canvases whose camera moved onto a view node. */
  moved: z.array(z.string()),
  /** The canvases whose document holds a camera kb cannot read, left as it is. */
  unread: z.array(z.string()),
  restored: RestoredSchema,
});
type MigrateOutput = z.infer<typeof migrateOutput>;

/** What a canvas's document holds under its own camera key, or undefined for none or no document. */
function legacyCameraOf(canvas: KbNode): { doc: CanvasDoc; raw: unknown } | undefined {
  const [stored] = canvas.props[CANVAS_IDS.canvasField] ?? [];
  if (stored?.t !== "str") return undefined;
  try {
    const doc = parseCanvasDoc(stored.v);
    const raw = doc.extra?.[LEGACY_CAMERA_KEY];
    return raw === undefined ? undefined : { doc, raw };
  } catch {
    return undefined;
  }
}

/** `canvas` holding `doc` with no camera key of its own. */
function withoutCamera(canvas: KbNode, doc: CanvasDoc, at: string): KbNode {
  const { [LEGACY_CAMERA_KEY]: _camera, ...rest } = doc.extra ?? {};
  const stripped: CanvasDoc = { ...doc, extra: rest };
  if (Object.keys(rest).length === 0) delete stripped.extra;
  return {
    ...canvas,
    props: {
      ...canvas.props,
      [CANVAS_IDS.canvasField]: [{ t: "str", v: stringifyCanvasDoc(stripped) }],
    },
    updatedAt: at,
  };
}

/** What moving one camera writes, and what came out of Trash for its view node. */
interface PlannedMove extends Pick<Place, "restored"> {
  readonly upserts: readonly KbNode[];
  readonly deletes: readonly NodeId[];
}

/** The write that moves `camera` onto the view node `canvas` is looked at through, over `stored`. */
const planMove = Effect.fn("ext.canvas.camera.migrate.plan")(function* (
  ctx: KbContext<NodeIndex>,
  stored: StoredGraph,
  canvas: KbNode,
  { doc, camera }: { readonly doc: CanvasDoc; readonly camera: CanvasCamera },
): Effect.fn.Return<PlannedMove, DomainError> {
  const at = yield* currentIso;
  const moved = withoutCamera(canvas, doc, at);
  const viewId = canvasViewIdOf(canvas, (id) => ctx.index.getNode(id));
  const view = viewId === null ? undefined : ctx.index.getNode(viewId);
  if (view !== undefined) {
    // A view node that looks through a camera of its own keeps it.
    if (readCanvasCamera(view.props) !== undefined)
      return { upserts: [moved], deletes: [], restored: [] };
    const looking = {
      ...view,
      props: { ...view.props, ...canvasCameraProps(camera) },
      updatedAt: at,
    };
    return { upserts: [moved, looking], deletes: [], restored: [] };
  }
  const place = yield* chosenPlace({ parent: viewsPlaceIn(stored), upserts: [] }, stored);
  const nodes = IndexedNodes.over(stored, place.upserts);
  nodes.put(moved);
  const { written } = yield* planViewProposal(nodes, place.parent, CanvasView, {
    params: { id: canvas.id, ...camera },
    host: canvas.id,
    text: "",
    default: false,
  });
  return { upserts: nodes.upserts(written), deletes: [], restored: place.restored };
});

const cameraMigrateEffect = Effect.fn("ext.canvas.camera.migrate")(function* (): Effect.fn.Return<
  MigrateOutput,
  DomainError,
  KbCtx | GraphWrites
> {
  const ctx = yield* KbCtx;
  const writes = yield* GraphWrites;
  const moved: string[] = [];
  const unread = new Set<string>();
  const restored: Place["restored"][number][] = [];
  for (const id of ctx.nodes.filter(isCanvasNode).map((node) => node.id)) {
    const written = yield* writes.commit(
      Effect.fnUntraced(function* (stored) {
        const canvas = ctx.index.getNode(id);
        const held = canvas === undefined ? undefined : legacyCameraOf(canvas);
        if (canvas === undefined || held === undefined) return null;
        const camera = parseLegacyCamera(held.raw);
        if (camera === undefined) {
          unread.add(id);
          return null;
        }
        return yield* planMove(ctx, stored, canvas, { doc: held.doc, camera });
      }),
    );
    if (written === null) continue;
    moved.push(id);
    restored.push(...written.restored);
  }
  return { moved, unread: [...unread], ...sayingRestored({ restored }) };
});

export const canvasCameraMigrate: ExtensionAction = {
  id: "camera.migrate",
  title: "Move canvas cameras onto their view nodes",
  description:
    "Move the camera of every canvas whose document still carries one (its own `camera` key, " +
    "written before a canvas's camera became its view node's setting) onto the canvas view node " +
    "it is looked at through, proposing one for it when it names none, and take the key out of " +
    "its document in the same write. A view node that already holds a camera keeps its own. " +
    "Answers which canvases moved, and which hold a camera kb cannot read, left as they are. " +
    "Running it again writes nothing.",
  mode: { kind: "write" },
  inputSchema: z.object({}),
  outputSchema: migrateOutput,
  effect: cameraMigrateEffect,
};
