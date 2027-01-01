import { Suspense, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bundledPlugin, type WireNode } from "@kb/contracts";
import { present, SYSTEM_IDS } from "@kb/model";
import { OutlineEditor } from "@kb/outline-ui";
import { TAG_IDS, tagsExtension, templatePageId } from "@kb/tags";
import { tagsUiPlugin } from "@kb/tags-ui";
import { browserHost, refNameIn, syncUiPlugins } from "@kb/ui-sdk";
import { installDomGlobals, type InstalledDom } from "@kb/ui-test-kit";
import { Overlays } from "@/overlays";
import { fixtureGraph } from "@/api/fixture-graph";
import { resetOutlineStore } from "@/test-support/outline-store";
import { outlineUiPlugin } from "@/test-support/outline-plugin";
import { syncPagePlugins } from "@/test-support/page-plugins";
import { useGraphStore } from "@/stores/graph.store";
import { useUiStore } from "@/stores/ui.store";
import { until } from "@/test-support/until";

const tag = "t.journal";
const page = templatePageId(tag);
const at = "2026-12-31T12:00:00.000Z";
const counts = { fingerprint: "plan", filled: 3, added: 2, changed: 1, removed: 1, affected: 12 };
function row(id: string, text: string, children: string[] = [], kind?: string): WireNode {
  return {
    id,
    text,
    children,
    createdAt: at,
    updatedAt: at,
    props: kind !== undefined ? { [SYSTEM_IDS.typeField]: [{ t: "ref", v: kind }] } : {},
  };
}
const nodes = [
  row(tag, "day", ["ordinary"], SYSTEM_IDS.tag),
  row("ordinary", "Ordinary tag child"),
  row("note", "Monday", ["line"], tag),
  row("line", "Review the day"),
  row(TAG_IDS.templates, "Templates", [page]),
  row(page, "#[[" + tag + "]] template", ["example"]),
  row("example", "Write here", [], tag),
];
function menu(id: string) {
  return browserHost().nodeCommands(
    { nodeId: id, nodeIds: [id], frameId: null },
    { close() {}, openStep() {} },
  );
}

async function updateButton(section: Element) {
  const find = () =>
    [...section.querySelectorAll("button")].find((b) => b.textContent.startsWith("Update"));
  await until(() => find() !== undefined);
  return present(find(), "update");
}

describe("templates on the page", () => {
  let dom: InstalledDom;
  let container: HTMLDivElement;
  let root: Root;
  beforeAll(() => {
    dom = installDomGlobals();
    const g = globalThis as Record<string, unknown>;
    g.IS_REACT_ACT_ENVIRONMENT = true;
    g.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    syncPagePlugins([outlineUiPlugin, bundledPlugin(tagsExtension, tagsUiPlugin)]);
  });
  afterAll(() => {
    syncUiPlugins([]);
    dom.restore();
  });
  beforeEach(() => {
    resetOutlineStore();
    useGraphStore
      .getState()
      .hydrateFromWire(
        [...fixtureGraph.nodes.filter((n) => n.id !== TAG_IDS.templates), ...nodes],
        fixtureGraph.rev,
        "fixtures",
      );
    useUiStore.getState().setWsStatus("idle");
    container = dom.window.document.createElement("div") as unknown as HTMLDivElement;
    dom.window.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });
  function actions(output: unknown = counts) {
    return vi.spyOn(browserHost(), "invoke").mockImplementation(async (id) => ({
      id,
      status: "succeeded",
      output: id === "ext.tags.preview" ? output : { page },
    }));
  }
  async function show(id: string) {
    await act(async () =>
      root.render(
        <Suspense fallback={null}>
          <OutlineEditor root={id} />
          <Overlays />
        </Suspense>,
      ),
    );
    await until(() => container.querySelector("[data-zoomed-root-header]") !== null);
  }

  function dialogButton(name: string) {
    const dialog = present(container.querySelector('[role="dialog"]'), "the confirmation dialog");
    return present(
      [...dialog.querySelectorAll("button")].find((b) => b.textContent === name),
      name,
    );
  }

  it("draws the template on the tag and asks before it updates what waits", async () => {
    const invoke = actions();
    const write = vi.spyOn(browserHost().writes, "writeAction").mockResolvedValue(true);
    await show(tag);
    await until(() => container.querySelector('[data-node-section="tags.template"]') !== null);
    const section = present(
      container.querySelector('[data-node-section="tags.template"]'),
      "the tag's section",
    );
    const headings = [...container.querySelectorAll("h2")].map((h) => h.textContent);
    const template = headings.indexOf("Template");
    expect(headings.some((title) => title.includes("Fields"))).toBe(false);
    expect(headings[template + 1]).toContain("Tagged with this");
    await until(() => section.textContent.includes("Write here"));
    const update = await updateButton(section);
    expect(update.textContent).toBe("Update 12 notes");
    await act(async () => {
      update.click();
      await vi.dynamicImportSettled();
    });
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain(
      "Add 2 rows, change 1, delete 1 and fill in 3 fields on 12 notes?",
    );
    await act(async () => dialogButton("Cancel").click());
    expect(write).not.toHaveBeenCalled();
    expect(new Set(invoke.mock.calls.map(([id]) => id))).toEqual(new Set(["ext.tags.preview"]));
    await act(async () => {
      update.click();
      await vi.dynamicImportSettled();
    });
    await act(async () => dialogButton("Update").click());
    expect(write).toHaveBeenLastCalledWith("ext.tags.update", { tag, expected: counts });
  });

  it.each([12, 0])("names the locked notes with %i others to update", async (affected) => {
    const expected = {
      ...counts,
      affected,
      blocked: [
        { id: "b", text: "Retro" },
        { id: "a", text: "Standup" },
      ],
    };
    actions(expected);
    const write = vi.spyOn(browserHost().writes, "writeAction").mockResolvedValue(true);
    await show("note");
    const update = present(
      menu("note").find((item) => item.label === "Update from template"),
      "update",
    );
    await act(async () => {
      await update.run();
      await vi.dynamicImportSettled();
    });
    const dialog = present(container.querySelector('[role="dialog"]'), "preview");
    if (affected) {
      expect(dialog.textContent).toContain(
        "12 notes? Retro and Standup are locked and stay as they are.",
      );
      await act(async () => dialogButton("Update").click());
      expect(write).toHaveBeenCalledWith("ext.tags.update", { node: "note", expected });
    } else {
      expect(dialog.textContent).toContain(
        "Retro and Standup are locked, so there is nothing to update.",
      );
      expect(
        [...dialog.querySelectorAll("button")].some((button) => button.textContent === "Update"),
      ).toBe(false);
      await act(async () => dialogButton("Close").click());
      expect(write).not.toHaveBeenCalled();
    }
  });

  it("edits the template in the regular outline", async () => {
    await show(page);
    expect(refNameIn(browserHost().schema(), page)).toBe("#day template");
    const crumbs = container.querySelector('[aria-label="Breadcrumb"]');
    expect(crumbs?.textContent).toContain("day");
    expect(crumbs?.textContent).toContain("Template");
    expect(crumbs?.textContent).not.toContain("Templates");
    expect(container.textContent).toContain("Write here");
    expect(container.textContent).toContain("day");
    expect(menu("example").map((item) => item.label)).not.toContain("Update from template");
  });

  it("adds a real row to its parent's template and updates just that parent", async () => {
    const invoke = actions();
    const write = vi.spyOn(browserHost().writes, "writeAction").mockResolvedValue(true);
    const add = present(
      menu("line").find((item) => item.label === "Add to the #day template"),
      "add",
    );
    await add.run();
    expect(write).toHaveBeenCalledWith("ext.tags.template", { tag, from: "line" });
    await show("note");
    const update = present(
      menu("note").find((item) => item.label === "Update from template"),
      "update",
    );
    await act(async () => {
      await update.run();
      await vi.dynamicImportSettled();
    });
    await act(async () => dialogButton("Update").click());
    expect(invoke).toHaveBeenCalledWith("ext.tags.preview", { node: "note" });
    expect(write).toHaveBeenLastCalledWith("ext.tags.update", { node: "note", expected: counts });
  });
});
