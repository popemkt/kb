import { Schema } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bundledPlugin } from "@kb/contracts";
import { DAYS_IDS, daysExtension } from "@kb/days";
import { daysUiPlugin } from "@kb/days-ui";
import { definePlugin } from "@kb/plugin";
import {
  getPath,
  provideRoute,
  RoutePoint,
  setToastSink,
  syncUiPlugins,
  type BrowserHost,
  type OutlineNode,
} from "@kb/ui-sdk";
import { installDomGlobals, testBrowserHost, testHostPlugin } from "@kb/ui-test-kit";
import { viewKey } from "@kb/views";
import { coreUiPlugin } from "@/core-plugin";
import { useGraphStore } from "@/stores/graph.store";
import { runKeyCommand } from "@/stores/page-commands";
import { useWorkspaceStore } from "@/stores/workspace.store";

const DAY = "n.friday";
const DAY_PATH = "/probe/day";
const EMPTY_PATH = "/probe/settings";
const AT = "2026-11-20T00:00:00Z";

function row(id: string, text: string, props: OutlineNode["props"] = {}): OutlineNode {
  return {
    id,
    text,
    props,
    children: [],
    parentId: null,
    collapsed: false,
    tags: [],
    createdAt: AT,
    updatedAt: AT,
  };
}

const probeView = viewKey(
  "probe.page",
  "Probe",
  Schema.Struct({ root: Schema.optionalKey(Schema.String) }),
);
const probe = definePlugin({
  name: "probe",
  apply: (ctx) =>
    ctx.contribute(
      RoutePoint,
      provideRoute({
        view: probeView,
        match: (path) => {
          if (path === DAY_PATH) return { root: DAY };
          return path === EMPTY_PATH ? {} : null;
        },
        frame: () => "full",
        pendingTitle: () => "Probe",
      }),
    ),
});

type Answer = Awaited<ReturnType<BrowserHost["invoke"]>>;

/** The page at `path` with days loaded, holding `rows`; `answer` is what `ext.days.today` comes to. */
function dayPage(path: string, rows: OutlineNode[], answer: Answer) {
  const dom = installDomGlobals(`https://kb.test${path}`);
  const invoke = vi.fn(() => Promise.resolve(answer));
  const host = testBrowserHost({ invoke });
  host.setNodes(rows);
  useGraphStore.setState({ rootNodeId: DAY });
  useWorkspaceStore.setState({ layout: { tabs: [{ id: "main", path }] }, focused: "main" });
  syncUiPlugins([
    testHostPlugin(host),
    coreUiPlugin,
    bundledPlugin(daysExtension, daysUiPlugin),
    probe,
  ]);
  const told: string[] = [];
  setToastSink((message) => told.push(message));
  restore = dom.restore;
  return { invoke, told };
}

const made = (id: string): Answer => ({
  status: "succeeded",
  id: DAYS_IDS.todayAction,
  output: { id },
});
const AWAY: Answer = {
  status: "failed",
  id: DAYS_IDS.todayAction,
  code: "internal",
  message: "kb is not reachable.",
};
const day = (id: string, key: string) =>
  row(id, key, { [DAYS_IDS.keyField]: [{ t: "str", v: key }] });

let restore = () => {};
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 23, 12));
});
afterEach(() => {
  syncUiPlugins([]);
  restore();
  vi.useRealTimers();
});

describe("day navigation from the focused pane", () => {
  it.each([
    [DAY_PATH, "2026-11-21"],
    [EMPTY_PATH, "2026-11-24"],
  ])("runs Next day from %s and opens %s", async (path, expected) => {
    const id = `days.${expected}`;
    const rows = [day(DAY, "2026-11-20"), row(id, expected)];
    const { invoke } = dayPage(path, rows, made(id));
    await runKeyCommand(DAYS_IDS.nextDayCommand, null);
    expect(invoke).toHaveBeenCalledWith(DAYS_IDS.todayAction, { day: expected });
    expect(getPath()).toBe(`/node/${id}`);
  });
});

describe("a day while kb is away", () => {
  const steps = [
    { command: DAYS_IDS.todayCommand, key: "2026-11-23", what: "Today" },
    { command: DAYS_IDS.nextDayCommand, key: "2026-11-24", what: "2026-11-24" },
  ];

  it.each(steps)("$what opens the day the page holds", async ({ command, key }) => {
    const { invoke, told } = dayPage(EMPTY_PATH, [day("n.held", key)], AWAY);
    await runKeyCommand(command, null);
    expect(getPath()).toBe("/node/n.held");
    expect(invoke).not.toHaveBeenCalled();
    expect(told).toEqual([]);
  });

  it.each(steps)("$what says why a day the page does not hold stays shut", async (step) => {
    const { told } = dayPage(EMPTY_PATH, [], AWAY);
    await runKeyCommand(step.command, null);
    expect(getPath()).toBe(EMPTY_PATH);
    expect(told).toEqual([`${step.what} did not open: kb is not reachable.`]);
  });
});
