import { Schema } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bundledPlugin } from "@kb/contracts";
import { DAYS_IDS, daysExtension } from "@kb/days";
import { SYSTEM_IDS } from "@kb/model";
import { daysUiPlugin } from "@kb/days-ui";
import { definePlugin } from "@kb/plugin";
import {
  capturePlace,
  getPath,
  provideRoute,
  RoutePoint,
  setToastSink,
  syncUiPlugins,
  type BrowserHost,
  type OutlineNode,
  watchLanding,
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
  return { host, invoke, told };
}

const made = (id: string): Answer => ({
  status: "succeeded",
  id: DAYS_IDS.todayAction,
  output: { id, made: [] },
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

/** `node` standing under `parentId`, with `children`. */
const placed = (node: OutlineNode, parentId: string | null, children: string[] = []) => ({
  ...node,
  parentId,
  children,
});

describe("a day in Trash", () => {
  const TODAY = "2026-11-23";
  const HELD = "n.held";
  /** A journal that holds its year, week and `days`, in Trash or out of it. */
  const journal = (inTrash: boolean, ...days: OutlineNode[]) => [
    placed(
      row(DAYS_IDS.family, "Days", { [DAYS_IDS.journalField]: [{ t: "ref", v: "n.journal" }] }),
      null,
    ),
    placed(row(SYSTEM_IDS.trash, "Trash"), null, inTrash ? ["n.journal"] : []),
    placed(row("n.journal", "Daily notes"), inTrash ? SYSTEM_IDS.trash : null, ["n.year"]),
    placed(day("n.year", "2026"), "n.journal", ["n.week"]),
    placed(
      day("n.week", "2026-W48"),
      "n.year",
      days.map(({ id }) => id),
    ),
    ...days.map((each) => placed(each, "n.week")),
  ];
  const held = day(HELD, TODAY);
  const brought: Answer = {
    status: "succeeded",
    id: DAYS_IDS.todayAction,
    output: { id: HELD, made: [], restored: [{ id: "n.journal", text: "Daily notes" }] },
  };

  /** The page at `path` with the journal in Trash; it hears that the server brought it out after its answer. */
  function trashedPage(path: string, days: OutlineNode[]) {
    const page = dayPage(path, journal(true, ...days), brought);
    page.invoke.mockImplementation(() => {
      setTimeout(() => page.host.setNodes(journal(false, held)));
      return Promise.resolve(brought);
    });
    const isOut = () => page.host.schema().trashRootOf(HELD) === undefined;
    return { ...page, isOut };
  }

  it("comes out when a person goes to today, which opens once the page holds it", async () => {
    const { invoke, isOut } = trashedPage(EMPTY_PATH, [held]);
    await runKeyCommand(DAYS_IDS.todayCommand, null);
    expect(invoke).toHaveBeenCalledWith(DAYS_IDS.todayAction, { day: TODAY });
    expect(getPath()).toBe(`/node/${HELD}`);
    expect(isOut()).toBe(true);
  });

  it("comes out for a capture, which waits for it, and is not asked for again", async () => {
    const { invoke, isOut } = trashedPage(EMPTY_PATH, [held]);
    expect(await capturePlace()).toEqual({ parent: HELD });
    expect(isOut()).toBe(true);
    expect(await capturePlace()).toEqual({ parent: HELD });
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("stays there while kb is away, and the capture goes to the top level", async () => {
    const { told } = dayPage(EMPTY_PATH, journal(true, held), AWAY);
    expect(await capturePlace()).toEqual({ parent: null });
    expect(told).toEqual([
      "Added at the top level, as its usual place did not open: kb is not reachable.",
    ]);
  });

  it.each([
    ["is there", [held]],
    ["would be made there", []],
  ])("a page that loads restores nothing where today %s", async (_, days) => {
    const { invoke, told } = trashedPage("/", days);
    await watchLanding()();
    expect(getPath()).toBe("/");
    expect(invoke).not.toHaveBeenCalled();
    expect(told).toEqual([]);
  });

  it("a page that loads opens today where only another day is in Trash", async () => {
    const [family, trash, ...rest] = journal(false, held);
    const other = day("n.other", "2026-11-20");
    dayPage(
      "/",
      [
        family,
        placed(trash ?? held, null, ["n.other"]),
        ...rest,
        placed(other, SYSTEM_IDS.trash),
      ].filter((node) => node !== undefined),
      AWAY,
    );
    await watchLanding()();
    expect(getPath()).toBe(`/node/${HELD}`);
  });
});
