/**
 * The design-system contract (DESIGN-UI.md → Design tokens → Design
 * systems): every design system contributed to `DesignSystemPoint` — core's
 * default, the page's families' and a plugin's own — answers to its key's
 * id, and is declared, so the seed holds its option, labelled, under
 * `sys.f.design-system`; its sheet holds only its own two blocks, and with
 * layer 1 its id names exactly one base block and one dark block (the
 * default's are layer 1's own); it restates every token layer 1 sets, in
 * every variant layer 1 sets it, except the shared and the derived ones,
 * and sets no shared and no unknown token; every layer-1 token resolves for
 * it in light and in dark, and every colour among them parses; the painter
 * adds its sheet after every sheet on the page; choosing it is writing
 * core's setting, which the Settings page draws with the page's field
 * editor as a gallery, each option a card painted by its system's own sheet,
 * and the page is then painted in it; a choice nobody contributes, or a system whose plugin unloads,
 * paints the default.
 *
 * A system with a missing token, a block under another id, a shared token
 * of its own, or a sheet the page never adds fails here; the rejecting
 * cases below hold the checks to that.
 */
import { act, createElement } from "react";
import { Effect } from "effect";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BUNDLED_DECLARATIONS } from "@kb/bundled";
import { declarationPlugin, defineExtension, type WireNode } from "@kb/contracts";
import { DESIGN_SYSTEM_OPTIONS, designSystemOptionId } from "@kb/appearance";
import { SYSTEM_IDS, extensionNodeId, present, type KbNode, type SeedOption } from "@kb/model";
import { foldSeed } from "@kb/seed";
import { definePlugin } from "@kb/plugin";
import {
  browserHost,
  currentContributions,
  oklchToRgb,
  syncUiPlugins,
  useOptionPreview,
} from "@kb/ui-sdk";
import { DesignSystemPoint, provideDesignSystem, type DesignSystem } from "@kb/appearance-kit";
import { installDomGlobals, type InstalledDom } from "@kb/ui-test-kit";
import { fixtureGraph } from "@/api/fixture-graph";
import { SettingsPage } from "@/components/prefs/settings-page";
import { designSystemsUiPlugin } from "@/design-systems";
import {
  baseSelector,
  darkSelector,
  type DesignSystemSheets,
  type Variant,
} from "@/lib/design-system-sheets";
import {
  PAINTED_STORAGE_KEY,
  SHEET_ATTRIBUTE,
  startDesignSystems,
} from "@/stores/design-system.store";
import { useGraphStore } from "@/stores/graph.store";
import { PAGE_FAMILIES, sheetsOf } from "@/test-support/design-systems";
import { syncPagePlugins } from "@/test-support/page-plugins";
import { until } from "@/test-support/until";

const VARIANTS: readonly Variant[] = ["light", "dark"];

/**
 * The inheritance rule. A system restates every token layer 1 sets, in
 * every variant layer 1 sets it, except:
 *  - shared tokens: the JSON Canvas presets are document colours — a card
 *    saved as "red" is red in every skin — so no system's sheet may set them;
 *  - derived tokens: what layer 1 works out wherever a system starts
 *    (`--lab-accent: var(--primary)`) follows that system, so a system
 *    inherits it unless it restates it on purpose. The inks the page draws in
 *    it may not restate: it says its own (`--ink-*`), and a level of text
 *    contrast moves them.
 */
const isShared = (token: string) => token.startsWith("--canvas-color-");

/** Layer 1's own declarations, read once: what a plugin's system copies and what each is held to. */
const LAYER1 = sheetsOf([]).layer1;
const isDerived = (token: string) => LAYER1.everySystem.has(token);
/** What a level of text contrast works out: the page's inks, and what a tag's is moved toward. */
const isMoved = (token: string) =>
  token === "--ink-limit" || Object.values(LAYER1.contrast).some((level) => level.has(token));
/** A colour that does not parse. What layer 1 works out from others is a formula, which the contrast guard works out. */
const isNoColour = (token: string, value: string) =>
  !isMoved(token) && value.startsWith("oklch(") && oklchToRgb(value) === null;
const restated = (decls: ReadonlyMap<string, string>) =>
  [...decls].filter(([token]) => !isShared(token) && !isDerived(token));

/** A block of `decls` under `selector`, as a sheet holds it. */
const block = (selector: string, decls: readonly (readonly [string, string])[]) =>
  `${selector} {\n${decls.map(([token, value]) => `  ${token}: ${value};`).join("\n")}\n}\n`;

/** A plugin's own system: layer 1's values restated under its id, so it is complete by construction. */
const PLAIN_KEY: SeedOption = { id: "plain.plain", label: "Plain" };
const PLAIN_SHEET =
  block(baseSelector(PLAIN_KEY.id), restated(LAYER1.base)) +
  block(darkSelector(PLAIN_KEY.id), restated(LAYER1.dark));
/** A family of the test's own: it declares its system, and its page plugin contributes it. */
const plainExtension = defineExtension({
  name: "plain",
  label: "Plain",
  declaredOptions: [{ kind: DESIGN_SYSTEM_OPTIONS, options: [PLAIN_KEY] }],
});
const plainPlugin = definePlugin({
  name: "plain",
  apply: (ctx) =>
    Effect.all(
      [
        ctx.plugin(declarationPlugin(plainExtension)),
        ctx.contribute(
          DesignSystemPoint,
          provideDesignSystem(PLAIN_KEY, { stylesheet: PLAIN_SHEET }),
        ),
      ],
      { discard: true },
    ),
});

const AT = "2026-01-01T00:00:00.000Z";
const CORE = extensionNodeId("core");
/** The seed of the bundled families and the test's own. */
const SEED = foldSeed([...BUNDLED_DECLARATIONS, plainExtension], AT).nodes;

/** The graph of that seed, with core's node choosing the design system `id` (none: nothing chosen). */
function choosing(id?: string): void {
  const settings: KbNode["props"] =
    id === undefined
      ? {}
      : { [SYSTEM_IDS.designSystemField]: [{ t: "ref", v: designSystemOptionId(id) }] };
  const nodes: WireNode[] = SEED.map((node) =>
    node.id === CORE ? { ...node, props: { ...node.props, ...settings } } : node,
  );
  act(() => useGraphStore.getState().hydrateFromWire(nodes, 1, "fixtures"));
}

/** Everything the contract says `id` breaks, read from `sheets`; none for a sound system. */
function contractFailures(sheets: DesignSystemSheets, id: string): readonly string[] {
  const system = sheets.systems.get(id);
  if (system === undefined) return [`${id}: not read`];
  const failures: string[] = [];
  const { base, dark } = system.named;
  if (base !== 1 || dark !== 1)
    failures.push(`${id}: ${base} base and ${dark} dark blocks name it`);
  for (const own of system.blocks) {
    if (own.selector !== baseSelector(id) && own.selector !== darkSelector(id))
      failures.push(`${id}: its sheet holds a block for ${own.selector}`);
    for (const token of own.decls.keys()) {
      if (isShared(token)) failures.push(`${id}: sets the shared ${token}`);
      else if (isMoved(token)) failures.push(`${id}: sets ${token}, which text contrast moves`);
      else if (!LAYER1.base.has(token))
        failures.push(`${id}: sets ${token}, which layer 1 does not`);
    }
  }
  for (const [layer, own, variant] of [
    [LAYER1.base, system.base, "base"],
    [LAYER1.dark, system.dark, "dark"],
  ] as const) {
    for (const [token] of restated(layer))
      if (!own.has(token)) failures.push(`${id}: its ${variant} block leaves ${token} to layer 1`);
  }
  for (const variant of VARIANTS) {
    for (const token of LAYER1.base.keys()) {
      try {
        const value = sheets.resolve(id, variant, token);
        if (isNoColour(token, value))
          failures.push(`${id}/${variant}: ${token} is no colour (${value})`);
      } catch (error) {
        failures.push(error instanceof Error ? error.message : String(error));
      }
    }
  }
  return failures;
}

/** Every design system the page's kernel holds now. */
const contributed = (): readonly DesignSystem[] =>
  currentContributions(DesignSystemPoint).map(({ value }) => value);

const html = () => document.documentElement;
const sheetOf = (id: string) =>
  [...document.head.querySelectorAll(`style[${SHEET_ATTRIBUTE}]`)].find(
    (element) => element.getAttribute(SHEET_ATTRIBUTE) === id,
  );

describe("every contributed design system", () => {
  let installed: InstalledDom;
  let stop: () => void;

  const g = globalThis as Record<string, unknown>;
  const savedStorage = g.localStorage;

  beforeAll(() => {
    installed = installDomGlobals();
    g.IS_REACT_ACT_ENVIRONMENT = true;
    // Where the painter records its paint for the next boot.
    g.localStorage = installed.window.localStorage;
    // A bundled sheet already on the page: the painter's must follow it.
    const bundled = document.createElement("style");
    bundled.id = "bundled";
    document.head.appendChild(bundled);
    syncPagePlugins([designSystemsUiPlugin, ...PAGE_FAMILIES, plainPlugin]);
    choosing();
    stop = startDesignSystems();
  });
  afterAll(() => {
    stop();
    syncUiPlugins([]);
    useGraphStore.getState().hydrateFromWire(fixtureGraph.nodes, fixtureGraph.rev, "fixtures");
    g.localStorage = savedStorage;
    installed.restore();
  });

  it("counts core's default first, the page's families' systems and a plugin's own", () => {
    const ids = contributed().map(({ key }) => key.id);
    expect(ids[0]).toBe("kb");
    expect(ids).toContain(PLAIN_KEY.id);
    expect(ids.length).toBeGreaterThan(2);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("answers to its declared id, and the seed holds its option, labelled, under the design-system field", () => {
    const field = SEED.find((node) => node.id === SYSTEM_IDS.designSystemField);
    for (const { id, value } of currentContributions(DesignSystemPoint)) {
      expect(id).toBe(value.key.id);
      const option = SEED.find((node) => node.id === designSystemOptionId(value.key.id));
      expect(option?.text, id).toBe(value.key.label);
      expect(field?.children).toContain(option?.id);
    }
  });

  it("is its own two blocks over layer 1, complete in both variants, every colour parsing", () => {
    const sheets = sheetsOf(contributed());
    for (const { key } of contributed()) expect(contractFailures(sheets, key.id)).toEqual([]);
  });

  it("derives what it does not restate from its own values, a sample on another's page included", () => {
    const fromOthers = [...LAYER1.base].filter(([, value]) => value.includes("var(--"));
    expect(fromOthers.map(([token]) => token)).toContain("--app-font-display");
    expect(fromOthers.filter(([token]) => !isDerived(token))).toEqual([]);
  });

  it("is added to the page after every sheet already on it", () => {
    const after = [...document.head.children].findIndex((element) => element.id === "bundled");
    for (const { key, stylesheet } of contributed()) {
      if (stylesheet === "") continue;
      const sheet = sheetOf(key.id);
      expect(sheet?.textContent, key.id).toBe(stylesheet);
      expect([...document.head.children].indexOf(sheet as Element)).toBeGreaterThan(after);
    }
  });

  it("paints the page once chosen, and the appearance names it", () => {
    for (const { key, stylesheet } of contributed()) {
      choosing(key.id);
      expect(html().getAttribute("data-theme")).toBe(key.id);
      expect(browserHost().appearance().designSystem).toBe(key.id);
      expect(JSON.parse(localStorage.getItem(PAINTED_STORAGE_KEY) ?? "null")).toEqual({
        id: key.id,
        stylesheet,
        textContrast: "standard",
      });
    }
  });

  it("with nothing chosen, or a choice nobody contributes, the default", () => {
    choosing(PLAIN_KEY.id);
    choosing();
    expect(html().getAttribute("data-theme")).toBe("kb");
    choosing(PLAIN_KEY.id);
    choosing("gone.gone");
    expect(html().getAttribute("data-theme")).toBe("kb");
  });

  it("whose plugin unloads: its sheet leaves the page, and a page it painted falls to the default", () => {
    choosing(PLAIN_KEY.id);
    act(() => syncPagePlugins([designSystemsUiPlugin, ...PAGE_FAMILIES]));
    expect(sheetOf(PLAIN_KEY.id)).toBeUndefined();
    expect(html().getAttribute("data-theme")).toBe("kb");
    act(() => syncPagePlugins([designSystemsUiPlugin, ...PAGE_FAMILIES, plainPlugin]));
    expect(html().getAttribute("data-theme")).toBe(PLAIN_KEY.id);
  });

  it("before the page's plugins or its graph arrive, what the boot record painted stands", () => {
    choosing(PLAIN_KEY.id);
    stop();
    act(() => syncUiPlugins([]));
    act(() => useGraphStore.setState({ index: null }));
    stop = startDesignSystems();
    // Nothing contributed: the sheet the boot record added stays.
    expect(sheetOf(PLAIN_KEY.id)?.textContent).toBe(PLAIN_SHEET);
    // Contributed, but no graph: the choice is unknown, so no default is painted over it.
    act(() => syncPagePlugins([designSystemsUiPlugin, ...PAGE_FAMILIES, plainPlugin]));
    expect(html().getAttribute("data-theme")).toBe(PLAIN_KEY.id);
    choosing(PLAIN_KEY.id);
    expect(html().getAttribute("data-theme")).toBe(PLAIN_KEY.id);
  });

  describe("the checks reject", () => {
    const broken = (stylesheet: string) =>
      contractFailures(sheetsOf([{ key: PLAIN_KEY, stylesheet }]), PLAIN_KEY.id);
    const missing = restated(LAYER1.base).slice(1);

    it("a system that leaves a token to layer 1", () => {
      const sheet =
        block(baseSelector(PLAIN_KEY.id), missing) +
        block(darkSelector(PLAIN_KEY.id), restated(LAYER1.dark));
      expect(broken(sheet)).toEqual([
        `${PLAIN_KEY.id}: its base block leaves ${restated(LAYER1.base)[0]?.[0]} to layer 1`,
      ]);
    });

    it("a block under another id, or none of its own", () => {
      expect(broken(PLAIN_SHEET + block(baseSelector("other"), []))).toContain(
        `${PLAIN_KEY.id}: its sheet holds a block for ${baseSelector("other")}`,
      );
      expect(broken("")).toContain(`${PLAIN_KEY.id}: 0 base and 0 dark blocks name it`);
    });

    it("a shared token, or one layer 1 does not set", () => {
      const sheet = PLAIN_SHEET + block(baseSelector(PLAIN_KEY.id), [["--canvas-color-1", "red"]]);
      expect(broken(sheet)).toContain(`${PLAIN_KEY.id}: sets the shared --canvas-color-1`);
      expect(
        broken(PLAIN_SHEET.replace("--background:", "--backgroung:")).some((failure) =>
          failure.includes("--backgroung, which layer 1 does not"),
        ),
      ).toBe(true);
    });

    it("an ink of the page's own, which no level of text contrast could move", () => {
      const sheet = PLAIN_SHEET + block(baseSelector(PLAIN_KEY.id), [["--foreground", "red"]]);
      expect(broken(sheet)).toContain(
        `${PLAIN_KEY.id}: sets --foreground, which text contrast moves`,
      );
    });

    it("a colour that does not parse", () => {
      const sheet = PLAIN_SHEET.replace(
        /--ink-foreground: [^;]+;/,
        "--ink-foreground: oklch(nope);",
      );
      expect(
        broken(sheet).some((failure) => failure.includes("--ink-foreground is no colour")),
      ).toBe(true);
    });
  });

  describe("in Settings", () => {
    let container: HTMLElement;
    let root: Root;

    beforeAll(async () => {
      choosing();
      container = document.createElement("div");
      document.body.appendChild(container);
      root = createRoot(container);
      act(() => root.render(createElement(SettingsPage, { part: "appearance" })));
      // A card loads behind lazy().
      // Its own setting's cards: the backdrop field's are a gallery too, and may land first.
      await until(
        () =>
          container.querySelector(
            `[data-setting="${SYSTEM_IDS.designSystemField}"] [data-option-card]`,
          ) !== null,
      );
    });
    afterAll(() => {
      act(() => root.unmount());
      container.remove();
    });

    const section = () => {
      const found = container.querySelector(`[data-setting="${SYSTEM_IDS.designSystemField}"]`);
      if (found === null) throw new Error("Settings draws no design-system setting");
      return found;
    };
    const card = (id: string) => {
      const found = section().querySelector(
        `[role="radio"][data-option="${designSystemOptionId(id)}"]`,
      );
      if (found === null) throw new Error(`the gallery draws no card for ${id}`);
      return found as HTMLElement;
    };

    it("draws core's setting as one field row, laid out as a gallery with a card per contributed system", () => {
      expect(section().querySelectorAll("[data-field-row]")).toHaveLength(1);
      expect(section().querySelector("[data-option-gallery]")).not.toBeNull();
      for (const { key } of contributed()) {
        expect(
          card(key.id).querySelector("[data-option-preview]")?.getAttribute("data-theme"),
        ).toBe(key.id);
      }
    });

    it("is chosen by a card, which writes core's setting, and the page and the gallery then show it", async () => {
      const ref = { t: "ref" as const, v: designSystemOptionId(PLAIN_KEY.id) };
      await act(async () => {
        card(PLAIN_KEY.id).click();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      const core = useGraphStore.getState().index?.getNode(CORE);
      expect(core?.props[SYSTEM_IDS.designSystemField]).toEqual([ref]);
      expect(html().getAttribute("data-theme")).toBe(PLAIN_KEY.id);
      expect(card(PLAIN_KEY.id).getAttribute("aria-checked")).toBe("true");
      expect(card(PLAIN_KEY.id).textContent).toContain(PLAIN_KEY.label);
    });

    it("moves the choice with the arrow keys, as a radiogroup does", async () => {
      const gallery = present(section().querySelector<HTMLElement>("[role='radiogroup']"), "it");
      const checked = () =>
        gallery.querySelector("[aria-checked='true']")?.getAttribute("data-option");
      const before = checked();
      await act(async () => {
        gallery.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      const core = useGraphStore.getState().index?.getNode(CORE);
      const now = core?.props[SYSTEM_IDS.designSystemField]?.[0];
      expect(now?.v).not.toBe(before);
      expect(checked()).toBe(now?.v);
    });

    it("previews each contributed system's option with its live swatch, and none for one nobody contributes", () => {
      const ids = [...contributed().map(({ key }) => key.id), "plain.gone"];
      function Previews() {
        const preview = useOptionPreview(SYSTEM_IDS.designSystemField);
        return createElement(
          "div",
          null,
          ids.map((id) =>
            createElement("p", { key: id, "data-id": id }, preview?.(designSystemOptionId(id))),
          ),
        );
      }
      const host = document.createElement("div");
      const previews = createRoot(host);
      act(() => previews.render(createElement(Previews)));
      expect(
        ids.map((id) =>
          host.querySelector(`[data-id="${id}"] [data-theme]`)?.getAttribute("data-theme"),
        ),
      ).toEqual([...contributed().map(({ key }) => key.id), undefined]);
      act(() => previews.unmount());
    });
  });
});
