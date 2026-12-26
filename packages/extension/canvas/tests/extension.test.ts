/**
 * The canvas family owns its vocabulary: its declaration seeds the `#canvas`
 * tag and the field it templates under the ids core once seeded, lists the
 * canvas list and the canvas page, and its shared plugin, which both hosts
 * load, contributes those views with no text of their own.
 */
import { describe, expect, test } from "bun:test";
import { Effect, Result } from "effect";
import { BUNDLED_DECLARATIONS, bundledSeed } from "@kb/bundled";
import { ContextReferencePoint, ViewKeyPoint, type PaneScreen } from "@kb/contracts";
import { SYSTEM_IDS } from "@kb/model";
import { makeKernel } from "@kb/plugin";
import { issueText, paramsFrom, viewNodeFor } from "@kb/views";
import {
  CANVAS_IDS,
  CANVAS_RUN_FIELDS,
  CanvasListView,
  CanvasView,
  canvasExtension,
  canvasPlugin,
  CANVAS_CARRIER,
} from "@kb/canvas";

const AT = "2026-01-01T00:00:00.000Z";

/** The views the shared plugin contributes, as a host's kernel holds them. */
function contributed() {
  return Effect.runSync(
    Effect.gen(function* () {
      const kernel = makeKernel({ host: "registry" });
      yield* kernel.load(canvasPlugin());
      const views = kernel.contributions(ViewKeyPoint).map(({ id, value }) => ({ id, value }));
      yield* kernel.shutdown;
      return views;
    }),
  );
}

describe("canvas family", () => {
  test("its comment ids are its own, none of core's", () => {
    for (const id of Object.values(CANVAS_IDS)) expect(Object.values(SYSTEM_IDS)).not.toContain(id);
  });

  test("its seed has #comment templating where a thread is pinned and whether it is resolved", () => {
    const seed = canvasExtension.seed?.(AT) ?? [];
    const tag = seed.find((node) => node.id === CANVAS_IDS.commentTag);
    expect(tag?.props[SYSTEM_IDS.fieldsField]?.map((value) => value.v)).toEqual([
      CANVAS_IDS.commentCanvasField,
      CANVAS_IDS.commentNodeField,
      CANVAS_IDS.commentItemField,
      CANVAS_IDS.commentAtField,
      CANVAS_IDS.commentStateField,
    ]);
    const state = seed.find((node) => node.id === CANVAS_IDS.commentStateField);
    expect(state?.children).toEqual([CANVAS_IDS.commentOpen, CANVAS_IDS.commentResolved]);
  });

  test("its ids keep the spelling core seeded them under", () => {
    expect(CANVAS_IDS).toMatchObject({ canvasTag: "sys.tag.canvas", canvasField: "sys.f.canvas" });
    expect(Object.values(SYSTEM_IDS)).not.toContain(CANVAS_IDS.canvasTag);
    expect(Object.values(SYSTEM_IDS)).not.toContain(CANVAS_IDS.canvasField);
  });

  test("its seed is the #canvas tag templating the field its document lives in", () => {
    const seed = canvasExtension.seed?.(AT) ?? [];
    expect(seed.map((node) => node.id).slice(0, 4)).toEqual([
      CANVAS_IDS.canvasField,
      CANVAS_RUN_FIELDS.input.field,
      CANVAS_RUN_FIELDS.output.field,
      CANVAS_IDS.canvasTag,
    ]);
    const tag = seed.find((node) => node.id === CANVAS_IDS.canvasTag);
    expect(tag?.props[SYSTEM_IDS.typeField]).toEqual([{ t: "ref", v: SYSTEM_IDS.tag }]);
    expect(tag?.props[SYSTEM_IDS.fieldsField]).toEqual([
      { t: "ref", v: CANVAS_IDS.canvasField },
      { t: "ref", v: CANVAS_RUN_FIELDS.input.field },
      { t: "ref", v: CANVAS_RUN_FIELDS.output.field },
    ]);
  });

  test("the bundled fold seeds its nodes and derives its views' options", () => {
    expect(BUNDLED_DECLARATIONS).toContain(canvasExtension);
    const ids = new Set(bundledSeed(AT).map((node) => node.id));
    for (const id of [
      CANVAS_IDS.canvasTag,
      CANVAS_IDS.canvasField,
      CANVAS_IDS.canvasProjectionField,
      CANVAS_IDS.canvasProjection2d,
      CANVAS_IDS.canvasProjection3d,
      CANVAS_IDS.canvasPoseField,
      CanvasListView.option,
      CanvasView.option,
    ]) {
      expect(ids.has(id)).toBe(true);
    }
  });

  test("its plugin takes the declaration's name and contributes its views with no text", () => {
    expect(canvasPlugin().name).toBe(canvasExtension.name);
    expect(canvasExtension.views?.map((view) => view.key)).toEqual([CanvasListView, CanvasView]);
    const views = contributed();
    expect(views.map((view) => view.id)).toEqual([CanvasListView.id, CanvasView.id]);
    expect(views.map((view) => view.value.text)).toEqual([undefined, undefined]);
  });

  test("its plugin contributes what a session fills from a canvas pane, and only from one", () => {
    const references = Effect.runSync(
      Effect.gen(function* () {
        const kernel = makeKernel({ host: "registry" });
        yield* kernel.load(canvasPlugin());
        const found = new Map(
          kernel.contributions(ContextReferencePoint).map(({ id, value }) => [id, value]),
        );
        yield* kernel.shutdown;
        return found;
      }),
    );
    expect([...references.keys()]).toEqual(["ext.canvas.open", "ext.canvas.selection"]);
    const open = references.get("ext.canvas.open");
    const selection = references.get("ext.canvas.selection");
    const onCanvas: PaneScreen = {
      id: "p1",
      route: "/canvas/c.one",
      view: { key: CanvasView.id, subject: "c.one" },
      focused: null,
      selection: ["item.a"],
    };
    const outline: PaneScreen = {
      ...onCanvas,
      route: "/",
      view: { key: "outline.main", subject: "c.one" },
    };
    expect(open?.resolve(onCanvas)).toBe("c.one");
    expect(selection?.resolve(onCanvas)).toEqual(["item.a"]);
    expect(open?.resolve(outline)).toBeUndefined();
    expect(selection?.resolve(outline)).toBeUndefined();
    expect(selection?.resolve({ ...onCanvas, selection: [] })).toBeUndefined();
  });

  test("one canvas is named by its node's id", () => {
    expect(CanvasView.id).toBe("canvas.page");
    expect(CanvasListView.id).toBe("canvas.list");
    expect(Result.getOrNull(paramsFrom(CanvasView, { id: "n.canvas" }))).toEqual({
      id: "n.canvas",
    });
    expect(Result.isFailure(paramsFrom(CanvasView, {}))).toBe(true);
  });

  test("its params come from the route, so a view node cannot hold them", () => {
    const proposed = viewNodeFor(CanvasView, { id: "n.canvas" }, null);
    expect(Result.isFailure(proposed) ? proposed.failure.map(issueText) : []).toEqual([
      "id: a view node of canvas.page cannot hold this setting; it reads back as: Missing key",
    ]);
  });

  test("its document field carries references: each card's node, each link's, a bound edge's ends", () => {
    expect(canvasExtension.refCarriers?.map((carrier) => carrier.field)).toEqual([
      CANVAS_IDS.canvasField,
    ]);
    const doc = {
      nodes: [
        { id: "c1", type: "kb-node", nodeId: "n.a", x: 0, y: 0, width: 10, height: 10 },
        {
          id: "t1",
          type: "text",
          text: "words, not [[n.words]]",
          x: 0,
          y: 20,
          width: 10,
          height: 10,
          link: { node: "n.d", item: "x" },
        },
        {
          id: "t2",
          type: "text",
          text: "out",
          x: 0,
          y: 40,
          width: 10,
          height: 10,
          link: { url: "https://tldraw.dev" },
        },
        { id: "c2", type: "kb-node", nodeId: "n.b", x: 20, y: 0, width: 10, height: 10 },
      ],
      edges: [
        {
          id: "e1",
          fromNode: "c1",
          toNode: "c2",
          kbLink: {
            mode: "native",
            via: "prop",
            fieldId: "f.rel",
            sourceNodeId: "n.a",
            targetNodeId: "n.c",
            bindingId: "b1",
          },
        },
      ],
    };
    expect(CANVAS_CARRIER.refsOf({ t: "str", v: JSON.stringify(doc) })).toEqual([
      "n.a",
      "n.d",
      "n.b",
      "n.a",
      "n.c",
    ]);
  });

  test("a value that is no canvas document carries no references", () => {
    expect(CANVAS_CARRIER.refsOf({ t: "str", v: "{not json" })).toEqual([]);
    expect(CANVAS_CARRIER.refsOf({ t: "str", v: "[]" })).toEqual([]);
    expect(CANVAS_CARRIER.refsOf({ t: "ref", v: "n.a" })).toEqual([]);
  });
});
