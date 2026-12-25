import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bundledSeed } from "@kb/bundled";
import type { WireNode } from "@kb/contracts";
import { isQueryNode, present, SYSTEM_IDS } from "@kb/model";
import { OutlineEditor, outlineNodes } from "@kb/outline-ui";
import { installDomGlobals, type InstalledDom } from "@kb/ui-test-kit";
import {
  browserHost,
  childInstanceKey,
  conditionsEdn,
  type MatchingAdd,
  projectedRowKey,
  syncUiPlugins,
  WORKSPACE_ROOT_ID,
} from "@kb/ui-sdk";
import { useGraphStore } from "@/stores/graph.store";
import { resetOutlineStore } from "@/test-support/outline-store";
import { syncPagePlugins } from "@/test-support/page-plugins";
import { outlineUiPlugin } from "@/test-support/outline-plugin";
import { WAIT_MS } from "@/test-support/until";

const ISO = "2026-08-08T05:00:00.000Z";
const TARGET = "n.spec";
const PLAIN = "we should write spec soon";

function wire(id: string, text: string, children: string[] = []): WireNode {
  return { id, text, props: {}, children, createdAt: ISO, updatedAt: ISO };
}

function graph(extra: WireNode[]) {
  const relation = wire("f.influences", "influences");
  relation.props[SYSTEM_IDS.typeField] = [{ t: "ref", v: SYSTEM_IDS.field }];
  relation.props[SYSTEM_IDS.relationInverseField] = [{ t: "str", v: "influenced by" }];
  const followUp = wire("n.follow-up", "Follow up after [[n.spec|Write spec]]");
  followUp.props[relation.id] = [{ t: "ref", v: TARGET }];
  return [
    ...bundledSeed(ISO).filter((node) => !isQueryNode(node)),
    wire(TARGET, "Write spec"),
    wire("n.project", "Project notes", ["n.decision", "n.follow-up"]),
    wire("n.decision", "Decision [[n.spec|Write spec]]", ["n.criteria"]),
    wire("n.criteria", "Acceptance criteria"),
    followUp,
    relation,
    wire("n.plain", PLAIN),
    ...extra,
  ];
}

/** The EDN of the query node `add` asks for. */
const ednOf = (add: MatchingAdd) =>
  add.props.find(({ field }) => field === SYSTEM_IDS.queryField)?.value.v;

/** How many referrers a place shows. */
const shownIn = (place: Element) => place.querySelectorAll("[data-backlink-id]").length;

const settled = async (assertion: () => void) => {
  await vi.waitFor(
    async () => {
      await act(async () => {});
      assertion();
    },
    { timeout: WAIT_MS },
  );
};

describe("node page references", () => {
  let dom: InstalledDom;
  let container: HTMLDivElement;
  let root: Root;

  beforeAll(() => {
    syncPagePlugins([outlineUiPlugin]);
    dom = installDomGlobals();
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterAll(() => {
    delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
    dom.restore();
    syncUiPlugins([]);
  });

  beforeEach(() => {
    resetOutlineStore();
    container = dom.window.document.createElement("div") as unknown as HTMLDivElement;
    dom.window.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  async function draw(nodeId?: string, extra: WireNode[] = []) {
    await act(async () => {
      useGraphStore.getState().hydrateFromWire(graph(extra), 1, "fixtures");
      if (nodeId !== undefined) useGraphStore.getState().zoomTo(nodeId);
      root.render(<OutlineEditor />);
    });
  }

  const find = (selector: string) => container.querySelector<HTMLElement>(selector);
  const count = (selector: string) => container.querySelectorAll(selector).length;
  const headings = () => [
    ...container.querySelectorAll<HTMLButtonElement>("[data-references-for] h2 button"),
  ];
  const heading = (name: string) =>
    present(
      headings().find((button) => button.textContent.startsWith(name)),
      `${name} heading`,
    );
  /** Open References, then its `parts` by the start of their headings. */
  async function openReferences(...parts: readonly string[]) {
    await settled(() => expect(headings()).not.toHaveLength(0));
    await act(async () => heading("References").click());
    for (const part of parts) await act(async () => heading(part).click());
  }
  /** The referrers shown through `field`, in order. */
  const shownThrough = (field: string) =>
    [...container.querySelectorAll(`[data-reference-relation="${field}"] [data-backlink-id]`)].map(
      (row) => row.getAttribute("data-backlink-id"),
    );
  const bulletOf = (row: string) =>
    present(find(`${row} [data-node-row] [data-bullet-kind]`), `${row} bullet`);
  const showMore = (label: string) =>
    present(
      [...container.querySelectorAll<HTMLElement>("[data-show-more]")].find((button) =>
        button.textContent.startsWith(label),
      ),
      label,
    );

  it("is one closed line that says how many, until it is opened", async () => {
    await draw(TARGET);
    await settled(() =>
      expect(heading("References").textContent).toBe(
        "References(2 · 1 influenced by · 2 mentions · 1 unlinked)",
      ),
    );
    expect(heading("References").getAttribute("aria-expanded")).toBe("false");
    expect(count("[data-backlink-id]")).toBe(0);
    expect(count("[data-unlinked-mention-id]")).toBe(0);

    await openReferences();
    expect(heading("References").getAttribute("aria-expanded")).toBe("true");
    // The first part opens with the section; the others wait behind their own lines.
    expect(headings().map((button) => button.getAttribute("aria-expanded"))).toEqual([
      "true",
      "true",
      "false",
      "false",
    ]);
    expect(shownThrough("f.influences")).toEqual(["n.follow-up"]);
    expect(count("[data-backlink-id]")).toBe(1);
    expect(heading("Unlinked mentions").getAttribute("aria-expanded")).toBe("false");
    expect(count("[data-unlinked-mention-id]")).toBe(0);
  });

  it("names the place the referrers are written in once, and folds a referrer's children by its bullet", async () => {
    await draw(TARGET);
    await openReferences("Mentioned in");
    // Both referrers are children of Project notes: one place, drawn as its row.
    const place = present(find('[data-reference-place="n.project"]'), "place");
    expect(place.querySelector("[data-node-row]")?.textContent).toBe("Project notes");
    expect(
      [...place.querySelectorAll("[data-backlink-id]")].map((row) =>
        row.getAttribute("data-backlink-id"),
      ),
    ).toEqual(["n.decision", "n.follow-up"]);

    expect(find('[data-backlink-id] [data-node-block][data-node-id="n.criteria"]')).toBeNull();
    await act(async () => bulletOf('[data-backlink-id="n.decision"]').click());
    const child = find('[data-backlink-id] [data-node-block][data-node-id="n.criteria"]');
    expect(child?.textContent).toContain("Acceptance criteria");
    expect(child?.dataset.instanceKey).not.toBe(
      childInstanceKey(projectedRowKey(TARGET, "n.decision"), "n.criteria"),
    );

    // The place's own bullet folds the place.
    await act(async () => bulletOf('[data-reference-place="n.project"] >').click());
    expect(count("[data-reference-place] [data-backlink-id]")).toBe(0);
  });

  it("folds by bullets that Tab reaches and that say whether they are open", async () => {
    await draw(TARGET);
    await openReferences("Mentioned in");
    const referrer = bulletOf('[data-backlink-id="n.decision"]');
    const place = bulletOf('[data-reference-place="n.project"] >');
    // A row that holds nothing to fold keeps its bullet out of the tab order.
    const leaf = bulletOf('[data-backlink-id="n.follow-up"]');
    expect([referrer.tabIndex, place.tabIndex, leaf.tabIndex]).toEqual([0, 0, -1]);
    expect(referrer.getAttribute("aria-expanded")).toBe("false");
    expect(place.getAttribute("aria-expanded")).toBe("true");
    expect(leaf.hasAttribute("aria-expanded")).toBe(false);

    // Enter on the bullet is the bullet's (a button's click), never the row's open.
    await act(async () => {
      const page = present(referrer.ownerDocument.defaultView, "the bullet's window");
      referrer.dispatchEvent(new page.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(useGraphStore.getState().rootNodeId).toBe(TARGET);
    await act(async () => referrer.click());
    expect(bulletOf('[data-backlink-id="n.decision"]').getAttribute("aria-expanded")).toBe("true");
  });

  it("lays Link over the words' end, never over a tag chip", async () => {
    const tag = wire("t.idea", "idea");
    tag.props[SYSTEM_IDS.typeField] = [{ t: "ref", v: SYSTEM_IDS.tag }];
    const tagged = wire("n.tagged", "please write spec today");
    tagged.props[SYSTEM_IDS.typeField] = [{ t: "ref", v: tag.id }];
    await draw(TARGET, [tag, tagged]);
    await openReferences("Unlinked mentions");
    const row = await vi.waitFor(() =>
      present(find('[data-unlinked-mention-id="n.tagged"]'), "tagged mention"),
    );
    const words = present(row.querySelector("[data-row-words]"), "the words' column");
    const action = present(row.querySelector("[data-row-actions]"), "Link's overlay");
    const chip = present(row.querySelector("[data-tag-chip]"), "the tag chip");
    expect(words.contains(action)).toBe(true);
    expect(words.contains(chip)).toBe(false);
    // The overlay never takes the pointer; only Link does, while it shows.
    expect(action.className).toContain("pointer-events-none");
    const target = present(action.querySelector("[data-reveal]"), "Link's reveal");
    expect(target.className).toContain("kb-hidden");
    expect(target.contains(row.querySelector('[data-link-mention="n.tagged"]'))).toBe(true);
  });

  it("names the row that holds a reference to the node, not the node itself", async () => {
    const reference = (id: string) => {
      const node = wire(id, "");
      node.props[SYSTEM_IDS.refTargetField] = [{ t: "ref", v: TARGET }];
      return node;
    };
    await draw(TARGET, [
      wire("n.reading", "Reading list", ["n.week"]),
      wire("n.week", "This week", ["n.context"]),
      reference("n.context"),
      // At the top level, Home holds it.
      reference("n.loose"),
    ]);
    await settled(() => expect(heading("References").textContent).toContain("4 mentions"));
    await openReferences("Mentioned in");

    const holder = '[data-reference-place="n.reading"] [data-backlink-id="n.week"]';
    expect(find(`${holder} [data-row-words]`)?.textContent).toBe("This week");
    expect(find('[data-backlink-id="n.context"]')).toBeNull();
    const home = find(`[data-backlink-id="${WORKSPACE_ROOT_ID}"] [data-row-words]`);
    expect(home?.textContent).toBe("Home");
    // Its bullet shows the reference where it stands.
    await act(async () => bulletOf(holder).click());
    expect(find(`${holder} [data-node-block][data-node-id="n.context"]`)).not.toBeNull();
  });

  /** Seven gaps and a note that hold the node as their rule, filed under Gaps, `n.gap-0` the newest. */
  function rules(): WireNode[] {
    const definition = (id: string, text: string, kind: string) => {
      const node = wire(id, text);
      node.props[SYSTEM_IDS.typeField] = [{ t: "ref", v: kind }];
      return node;
    };
    const holding = (id: string, text: string, tags: string[], at: number): WireNode => ({
      ...wire(id, text),
      updatedAt: `2026-08-1${9 - at}T00:00:00.000Z`,
      props: {
        [SYSTEM_IDS.typeField]: tags.map((v) => ({ t: "ref", v })),
        "f.rule": [{ t: "ref", v: TARGET }],
      },
    });
    const gaps = Array.from({ length: 7 }, (_, i) =>
      holding(`n.gap-${i}`, `Gap ${i}`, i === 1 ? ["t.gap", "t.urgent"] : ["t.gap"], i),
    );
    return [
      definition("t.gap", "gap", SYSTEM_IDS.tag),
      definition("t.urgent", "urgent", SYSTEM_IDS.tag),
      definition("f.rule", "rule", SYSTEM_IDS.field),
      wire(
        "n.gaps",
        "Gaps",
        gaps.map((gap) => gap.id),
      ),
      ...gaps,
    ];
  }

  it("lists the referrers of each field, the most used first, a shared tag said once", async () => {
    await draw(TARGET, rules());
    // The node that is in two parts counts once in all.
    await settled(() =>
      expect(heading("References").textContent).toBe(
        "References(9 · 7 as rule · 1 influenced by · 2 mentions · 1 unlinked)",
      ),
    );
    await openReferences();
    expect(headings().map((button) => button.textContent)).toEqual([
      expect.stringMatching(/^References/),
      "as rulegap(7)",
      "influenced by(1)",
      "Mentioned in(2)",
      "Unlinked mentions(1)",
    ]);
    // Newest edit first, five rows, then more.
    expect(shownThrough("f.rule")).toEqual([0, 1, 2, 3, 4].map((i) => `n.gap-${i}`));
    const chipsOf = (id: string) =>
      [...container.querySelectorAll(`[data-backlink-id="${id}"] [data-tag-chip]`)].map(
        (chip) => chip.textContent,
      );
    expect(chipsOf("n.gap-0")).toEqual([]);
    expect(chipsOf("n.gap-1")).toEqual(["urgent"]);
    expect(find('[data-backlink-id="n.gap-0"] [data-aside]')?.textContent).toBe("in Gaps");
    await act(async () => showMore("Show 2 more").click());
    expect(shownThrough("f.rule")).toHaveLength(7);
  });

  it("leaves a tag's instances to its page's list of them, but for one whose text names the tag", async () => {
    const tagged = (id: string, text: string, kind: string) => {
      const node = wire(id, text);
      node.props[SYSTEM_IDS.typeField] = [{ t: "ref", v: kind }];
      return node;
    };
    const subtag = tagged("t.subtag", "subgap", SYSTEM_IDS.tag);
    subtag.props[SYSTEM_IDS.extendsField] = [{ t: "ref", v: "t.gap" }];
    await draw("t.gap", [
      tagged("t.gap", "gap", SYSTEM_IDS.tag),
      subtag,
      tagged("n.plain-gap", "Leaks", "t.gap"),
      tagged("n.naming-gap", "What a [[t.gap]] is", "t.gap"),
    ]);
    await settled(() => expect(count("[data-instances-of] [data-node-row]")).toBe(2));
    await settled(() => expect(heading("References").textContent).toBe("References(2 mentions)"));
    await openReferences();
    expect(find('[data-backlink-id="n.naming-gap"]')).not.toBeNull();
    // A tag that extends it points here through a system field, which names no relation.
    expect(find('[data-backlink-id="t.subtag"]')).not.toBeNull();
    expect(find('[data-backlink-id="n.plain-gap"]')).toBeNull();
  });

  it("opens a field's referrers as a query node that answers them", async () => {
    await draw(TARGET, rules());
    await openReferences();
    const added = vi.spyOn(browserHost().writes, "addMatchingNode");
    const button = present(
      find('[data-reference-relation="f.rule"] [data-open-as-query]'),
      "Open as query",
    );
    await act(async () => button.click());
    expect(added).toHaveBeenCalledOnce();
    const query = present(added.mock.calls[0]?.[0], "the query node");
    expect(query).toMatchObject({ parent: TARGET, text: "#gap · rule is Write spec" });
    expect(ednOf(query)).toBe(
      conditionsEdn([
        { kind: "field-is", field: SYSTEM_IDS.typeField, values: [{ t: "ref", v: "t.gap" }] },
        { kind: "field-is", field: "f.rule", values: [{ t: "ref", v: TARGET }] },
      ]),
    );
    // The page is the query's now, under the node, its rows the referrers'.
    await settled(() => {
      const { rootNodeId } = useGraphStore.getState();
      expect(outlineNodes().get(rootNodeId)).toMatchObject({ parentId: TARGET, text: query.text });
      const rows = [...container.querySelectorAll<HTMLElement>('[data-node-id^="n.gap-"]')];
      expect(new Set(rows.map((row) => row.dataset.nodeId))).toEqual(
        new Set(Array.from({ length: 7 }, (_, i) => `n.gap-${i}`)),
      );
    });
  });

  it("shows a few places and a few rows of each, and each place reveals more on its own", async () => {
    // Twelve places, each with five referrers.
    const places = Array.from({ length: 12 }, (_, p) => {
      const rows = Array.from({ length: 5 }, (_row, r) =>
        wire(`n.p${p}-r${r}`, `Row ${r} of place ${p} on [[${TARGET}|Write spec]]`),
      );
      return [
        wire(
          `n.p${p}`,
          `Place ${p}`,
          rows.map((row) => row.id),
        ),
        ...rows,
      ];
    });
    await draw(TARGET, places.flat());
    await settled(() => expect(heading("References").textContent).toContain("62 mentions"));
    await openReferences("Mentioned in");
    // n.project holds two; the twelve places hold five each.
    expect(count("[data-reference-place]")).toBe(5);
    const fives = [...container.querySelectorAll("[data-reference-place]")].filter(
      (place) => place.getAttribute("data-reference-place") !== "n.project",
    );
    expect(fives.map(shownIn)).toEqual(fives.map(() => 3));

    const before = count("[data-reference-place] [data-backlink-id]");
    await act(async () =>
      present(
        fives[0]?.querySelector<HTMLElement>("[data-show-more]"),
        "the place's Show more",
      ).click(),
    );
    expect(shownIn(present(fives[0], "place"))).toBe(5);
    expect(count("[data-reference-place] [data-backlink-id]")).toBe(before + 2);
    // The other places keep what they showed.
    expect(fives.slice(1).map(shownIn)).toEqual(fives.slice(1).map(() => 3));
    // Folded and opened again, it shows as far as it did.
    const bullet = present(
      fives[0]?.querySelector<HTMLElement>("[data-bullet-kind]"),
      "the place's bullet",
    );
    await act(async () => bullet.click());
    expect(shownIn(present(fives[0], "place"))).toBe(0);
    await act(async () => bullet.click());
    expect(shownIn(present(fives[0], "place"))).toBe(5);

    await act(async () => showMore("Show 8 more places").click());
    expect(count("[data-reference-place]")).toBe(13);
  });

  it("links a matched span in one undo step and moves the row between sections", async () => {
    await draw(TARGET);
    await openReferences("Mentioned in", "Unlinked mentions");
    await settled(() =>
      expect(find('[data-link-mention="n.plain"]')?.hasAttribute("disabled")).toBe(false),
    );
    // The action is laid over the row, not beside it.
    expect(find('[data-unlinked-mention-id="n.plain"] [data-row-actions]')).not.toBeNull();
    await act(async () => present(find('[data-link-mention="n.plain"]'), "Link").click());
    await settled(() => expect(find('[data-backlink-id="n.plain"]')).not.toBeNull());
    expect(find('[data-link-mention="n.plain"]')).toBeNull();
    expect(outlineNodes().get("n.plain")?.text).toBe("we should [[n.spec|write spec]] soon");
    expect(useGraphStore.getState().undoStack).toHaveLength(1);

    await act(async () => {
      dom.window.dispatchEvent(
        new dom.window.KeyboardEvent("keydown", { key: "z", ctrlKey: true }),
      );
    });
    // Back among the unlinked mentions, which stay open as they were.
    await settled(() =>
      expect(find('[data-link-mention="n.plain"]')?.hasAttribute("disabled")).toBe(false),
    );
    expect(outlineNodes().get("n.plain")?.text).toBe(PLAIN);
  });

  it("says a query that did not finish in its place, and asks it again", async () => {
    let over = true;
    await act(async () => {
      useGraphStore.getState().hydrateFromWire(graph([]), 1, "fixtures");
      const { transport } = present(useGraphStore.getState().index, "the replica");
      const run = transport.run.bind(transport);
      vi.spyOn(transport, "run").mockImplementation((request) =>
        over && request.edn.includes(":node/mentions")
          ? Promise.resolve({
              kind: "over-budget",
              budgetMs: 3000,
              generation: useGraphStore.getState().index?.generation ?? 0,
            })
          : run(request),
      );
      useGraphStore.getState().zoomTo("n.decision");
      root.render(<OutlineEditor />);
    });
    const section = () => present(find('[data-references-for="n.decision"]'), "References");
    await settled(() => expect(section().textContent).toContain("took longer than 3 s to run"));
    // The rows above it stay.
    expect(find('[data-node-id="n.criteria"]')?.textContent).toContain("Acceptance criteria");
    expect(container.textContent).not.toContain("crashed");

    const ask = () => present(find("[data-ask-again]"), "Ask again");
    await act(async () => ask().click());
    // It failed again, and still says so.
    await settled(() => expect(ask().textContent).toBe("Ask again"));

    over = false;
    await act(async () => {
      ask().click();
      await Promise.resolve();
    });
    await settled(() => expect(find("[data-ask-again]")).toBeNull());
  });

  it("reveals the next batch of unlinked mentions on demand", async () => {
    await draw(
      TARGET,
      Array.from({ length: 50 }, (_, i) => wire(`n.mention-${i}`, PLAIN)),
    );
    await settled(() =>
      expect(heading("References").textContent).toContain("2 mentions · 51 unlinked"),
    );
    await openReferences("Unlinked mentions");
    expect(count("[data-link-mention]")).toBe(3);
    await act(async () => showMore("Show 10 more").click());
    expect(count("[data-link-mention]")).toBe(13);
  });
});
