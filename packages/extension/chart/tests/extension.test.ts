/**
 * The chart family owns its vocabulary: its declaration seeds `sys.f.chart`
 * under the id core once declared, lists the chart view, and both hosts'
 * entries are its shared plugin, differing only in the painter they hand it.
 */
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { ViewKeyPoint, type KbContext } from "@kb/contracts";
import { SYSTEM_IDS, type KbNode } from "@kb/model";
import { makeKernel } from "@kb/plugin";
import { GraphIndex, derivedWith } from "@kb/query";
import {
  CHART_IDS,
  ChartView,
  chartExtension,
  chartPlugin,
  type ChartPainter,
  type ChartParams,
} from "@kb/chart";

const AT = "2026-01-01T00:00:00.000Z";
const PAINTER: ChartPainter = {
  svg: ({ data }) => Effect.succeed(`<svg>${JSON.stringify(data)}</svg>`),
};
const PARAMS: ChartParams = { source: "q", spec: { mark: "bar", encoding: {} } };

/** A session holding one query node, which counts the queries asked in it. */
function counted() {
  const query: KbNode = {
    id: "q",
    text: "Ids",
    children: [],
    props: { [SYSTEM_IDS.queryField]: [{ t: "str", v: "[:find ?id :where [?n :node/id ?id]]" }] },
    order: "a",
    createdAt: AT,
    updatedAt: AT,
  };
  let asked = 0;
  class Counting extends GraphIndex {
    override answerDatalog(...args: Parameters<GraphIndex["answerDatalog"]>) {
      asked += 1;
      return super.answerDatalog(...args);
    }
  }
  const ctx = {
    index: new Counting([query], { derived: derivedWith({}) }),
  } as unknown as KbContext;
  return { ctx, asked: () => asked };
}

/** The chart view's text as a plugin contributes it. */
function contributedText(painter?: ChartPainter) {
  return Effect.runSync(
    Effect.gen(function* () {
      const kernel = makeKernel({ host: "registry" });
      yield* kernel.load(chartPlugin(painter === undefined ? {} : { painter }));
      const views = kernel.contributions(ViewKeyPoint).map(({ id, value }) => ({ id, value }));
      yield* kernel.shutdown;
      return views;
    }),
  );
}

describe("chart family", () => {
  test("its declaration seeds the chart field under its frozen id", () => {
    expect(chartExtension.seed?.(AT).map((node) => node.id)).toEqual(["sys.f.chart"]);
    expect(CHART_IDS.chartField).toBe("sys.f.chart");
  });

  test("its declaration lists the chart view", () => {
    expect(chartExtension.views?.map((view) => view.key)).toEqual([ChartView]);
  });

  test("its plugin takes the declaration's name, and draws a figure only with a painter", () => {
    expect(chartPlugin().name).toBe(chartExtension.name);
    const bare = contributedText();
    const painted = contributedText(PAINTER);
    expect(bare.map((view) => view.id)).toEqual([ChartView.id]);
    expect(painted.map((view) => view.id)).toEqual([ChartView.id]);
    const { ctx } = counted();
    const drawn = (views: ReturnType<typeof contributedText>) =>
      views.map((view) => view.value.text?.(ctx, PARAMS, null).figure !== undefined);
    expect(drawn(bare)).toEqual([false]);
    expect(drawn(painted)).toEqual([true]);
  });

  test("its body and its figure draw the rows of one asking of its query", () => {
    const { ctx, asked } = counted();
    const said = contributedText(PAINTER)[0]?.value.text?.(ctx, PARAMS, null);
    expect(said?.body).toContain("| q |");
    expect(Effect.runSync(said?.figure ?? Effect.succeed(null))).toContain('"values":[{"id":"q"}]');
    expect(asked()).toBe(1);
  });
});
