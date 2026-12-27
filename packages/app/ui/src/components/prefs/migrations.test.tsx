/**
 * Pending migrations in Settings and the header, through the real App
 * (DESIGN-UI.md → Settings → Migrations, and Migrations ready to review):
 * what both draw is `migration.list`'s output, the list `kb migrate` prints
 * and MCP calls, so the stand-in server answers that action and nothing
 * else about migrations.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Window } from "happy-dom";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { ActionRequest, GraphSnapshot } from "@kb/contracts";
import { bundledSeed } from "@kb/bundled";
import { present } from "@kb/model";
import { setFetchGraphSnapshot } from "@/api/graph";
import { setPostAction } from "@/api/action";
import { Unreached } from "@/api/reach";
import { loadManifest } from "@/lib/manifest";
import { invoke, resetPushLaneForTests } from "@/session/runtime";
import { useGraphStore } from "@/stores/graph.store";
import { useMigrationsStore, type MigrationRow } from "@/stores/migrations.store";
import { ISO, REPORT } from "@/test-support/extension-report-fixture";
import { until } from "@/test-support/until";
import { App } from "@/components/App";

const RENAME: MigrationRow = {
  id: "fam.rename",
  title: "Rename old to new",
  state: null,
  pending: true,
  changes: 2,
};
const KEPT: MigrationRow = {
  id: "fam.kept",
  title: "Move dates",
  state: "kept",
  pending: false,
  changes: 0,
};

/** What the graph takes to settle after its last write, and some. */
const pause = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 1500)));

const snapshot = (): GraphSnapshot => ({ rev: 3, nodes: bundledSeed(ISO) });

describe("pending migrations in the UI", () => {
  let dom: Window;
  let container: HTMLDivElement;
  let root: Root;
  let asked: ActionRequest[] = [];
  /** What the stand-in server's `migration.list` answers: its rows, or a failure. */
  let listed: readonly MigrationRow[] | "fails" = [];
  /** Whether the server is out of reach. */
  let away = false;

  beforeAll(() => {
    dom = new Window({ url: "http://localhost/" });
    const g = globalThis as Record<string, unknown>;
    g.window = dom;
    g.document = dom.document;
    g.HTMLElement = dom.HTMLElement;
    g.KeyboardEvent = dom.KeyboardEvent;
    g.MouseEvent = dom.MouseEvent;
    g.PointerEvent = dom.MouseEvent;
    g.Node = dom.Node;
    g.CSS = { escape: (s: string) => s };
    g.IS_REACT_ACT_ENVIRONMENT = true;
    g.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    g.WebSocket = class {
      close(): void {}
      send(): void {}
      addEventListener(): void {}
      removeEventListener(): void {}
    };
    setFetchGraphSnapshot(() => Promise.resolve(snapshot()));
    setPostAction((invocation) => {
      asked.push(invocation);
      if (away) return Promise.reject(new Unreached("away"));
      if (invocation.id === "migration.list" && listed === "fails")
        return Promise.resolve({
          status: "failed",
          id: invocation.id,
          code: "forbidden",
          message: "migration.list is not granted",
          rev: 3,
        });
      const output =
        invocation.id === "migration.list"
          ? { migrations: listed }
          : invocation.id === "extension.list"
            ? REPORT
            : invocation.id === "extension.footprint"
              ? { rows: [] }
              : invocation.id === "kb.manifest"
                ? { actions: [], views: [], extensions: REPORT.extensions }
                : invocation.id === "extension.marketplace.list"
                  ? { marketplaces: [] }
                  : {};
      return Promise.resolve({ status: "succeeded", id: invocation.id, output, rev: 3 });
    });
  });

  afterAll(() => {
    setFetchGraphSnapshot(null);
    setPostAction(null);
  });

  /** Draw the App at `/` with the server's list at `rows`. */
  async function mount(rows: readonly MigrationRow[] | "fails"): Promise<void> {
    listed = rows;
    asked = [];
    useMigrationsStore.setState({ reading: null, dismissed: new Set() });
    dom.history.pushState({}, "", "/");
    container = dom.document.createElement("div") as unknown as HTMLDivElement;
    dom.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
    await act(async () => {
      root.render(<App />);
    });
    await until(() => useMigrationsStore.getState().reading !== null);
  }

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const note = () => container.querySelector<HTMLElement>("header [data-migrations-note]");
  const lists = () => asked.filter((call) => call.id === "migration.list").length;
  const group = () => container.querySelector<HTMLElement>("section#migrations");
  const card = (id: string) =>
    present(container.querySelector<HTMLElement>(`[data-testid="migration-${id}"]`), id);

  async function openFromNote(): Promise<void> {
    await act(async () => {
      present(note()?.querySelector("a"), "the line's link").click();
    });
    await until(() => group() !== null);
  }

  it("the header's line counts the pending migrations and lands on Settings' Migrations", async () => {
    await mount([RENAME, KEPT]);
    expect(lists()).toBeGreaterThan(0);
    await until(() => note()?.textContent.includes("1 migration ready to review") === true);
    expect(note()?.querySelector("a")?.getAttribute("href")).toBe(
      "/settings/extensions#migrations",
    );
    await openFromNote();
    expect(dom.location.pathname).toBe("/settings/extensions");
    expect(dom.location.hash).toBe("#migrations");
    // The group is open and its caption counts them, and those ready to review.
    expect(group()?.dataset.open).toBe("true");
    expect(group()?.textContent).toContain("2 · 1 ready to review");
  });

  it("draws one card per listed migration, its pill, and a button to its procedure", async () => {
    const all: MigrationRow[] = [
      RENAME,
      KEPT,
      { ...RENAME, id: "fam.a", state: "previewed" },
      { ...RENAME, id: "fam.b", state: "applied" },
      { ...RENAME, id: "fam.c", state: "verified" },
      { ...RENAME, id: "fam.d", state: "failed" },
      { ...RENAME, id: "fam.e", state: "rolled-back" },
      { ...RENAME, id: "fam.f", pending: false, changes: 0 },
      { ...RENAME, id: "fam.g", changes: 0, problem: "the script threw" },
    ];
    await mount(all);
    await openFromNote();
    const cards = [...container.querySelectorAll<HTMLElement>('[data-testid^="migration-"]')];
    expect(cards.map((el) => el.dataset.testid)).toEqual(all.map((m) => `migration-${m.id}`));
    const pill = (id: string) => card(id).querySelector("[data-migration-state]")?.textContent;
    expect(all.map((m) => pill(m.id))).toEqual([
      "pending",
      "kept",
      "previewed",
      "applied",
      "verified",
      "failed",
      "rolled back",
      "nothing to do",
      "cannot plan",
    ]);
    expect(card("fam.rename").textContent).toContain("fam.rename · 2 nodes to write now");
    expect(card("fam.g").textContent).toContain("cannot plan: the script threw");
    const open = (id: string) =>
      present(card(id).querySelector<HTMLButtonElement>("[data-migration-open]"), id);
    expect(open("fam.kept").textContent).toBe("Open");
    expect(open("fam.rename").textContent).toBe("Review");
    await act(async () => open("fam.rename").click());
    expect(dom.location.pathname).toBe("/procedure/migration.fam.rename");
  });

  it("a dismissal holds for the session, until another migration is pending", async () => {
    await mount([RENAME, KEPT]);
    await until(() => note() !== null);
    await act(async () => {
      present(
        note()?.querySelector<HTMLButtonElement>('button[aria-label="Dismiss for this session"]'),
        "dismiss",
      ).click();
    });
    expect(note()).toBeNull();
    // Read again, the same pending migration stays dismissed.
    await act(async () => loadManifest());
    await until(() => lists() > 1);
    expect(note()).toBeNull();
    // A migration pending later brings the line back, counting only it.
    listed = [RENAME, { ...KEPT, id: "fam.new", state: null, pending: true, changes: 1 }];
    await act(async () => loadManifest());
    await until(() => note()?.textContent.includes("1 migration ready to review") === true);
    // Nothing opened by itself: still on the page it was.
    expect(dom.location.pathname).toBe("/");
  });

  it("reads again once for a run of writes, and only while a family declares a migration", async () => {
    const [node] = bundledSeed(ISO);
    /** Ten writes made elsewhere, on their way to the page one after another. */
    const writes = async () => {
      for (let n = 0; n < 10; n++) {
        await act(async () => {
          useGraphStore
            .getState()
            .applyTx([{ ...present(node, "a node"), text: `write ${n}` }], [], { rev: 4 + n });
          await new Promise((resolve) => setTimeout(resolve, 20));
        });
      }
    };
    await mount([]);
    const before = lists();
    await writes();
    await pause();
    expect(lists()).toBe(before);
    expect(note()).toBeNull();
    listed = [RENAME];
    await act(async () => loadManifest());
    await until(() => note() !== null);
    const declared = lists();
    listed = [{ ...RENAME, state: "kept", pending: false, changes: 0 }];
    await writes();
    expect(lists()).toBe(declared);
    await until(() => note() === null);
    await pause();
    expect(lists()).toBe(declared + 1);
  });

  it("keeps the line through an edit made while kb is away, which it asks nothing for", async () => {
    await mount([RENAME]);
    await until(() => note() !== null);
    const before = lists();
    away = true;
    try {
      const id = bundledSeed(ISO)[0]?.id;
      await act(async () => {
        const receipt = await invoke("node.update", { id, text: "while kb is away" });
        expect(receipt.status).toBe("succeeded");
      });
      await pause();
      expect(lists()).toBe(before);
      expect(note()?.textContent).toContain("1 migration ready to review");
    } finally {
      away = false;
      resetPushLaneForTests();
    }
  });

  it("says when no family declares one, and when the list could not be read", async () => {
    await mount([]);
    dom.history.pushState({}, "", "/settings/extensions");
    await act(async () => dom.dispatchEvent(new dom.PopStateEvent("popstate")));
    await until(() => group() !== null);
    expect(group()?.querySelector('[data-testid="migrations-empty"]')?.textContent).toBe(
      "No family declares a data migration.",
    );
    act(() => root.unmount());
    container.remove();
    await mount("fails");
    expect(note()).toBeNull();
    dom.history.pushState({}, "", "/settings/extensions");
    await act(async () => dom.dispatchEvent(new dom.PopStateEvent("popstate")));
    await until(() => group() !== null);
    const unread = present(group()?.querySelector('[data-testid="migrations-unread"]'), "unread");
    expect(unread.getAttribute("role")).toBe("alert");
    expect(unread.textContent).toContain("migration.list is not granted");
    listed = [RENAME];
    await act(async () => present(unread.querySelector("button"), "read again").click());
    await until(() => container.querySelector('[data-testid="migration-fam.rename"]') !== null);
  });
});
