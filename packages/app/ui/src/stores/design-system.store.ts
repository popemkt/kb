/**
 * The design system the page is painted in (DESIGN-UI.md → Design tokens →
 * Design systems): the contributed one core's setting chooses
 * (`sys.f.design-system`, `shownDesignSystem`), else the first contributed,
 * core's default, so a stale or unknown choice paints the default. And the
 * level of text contrast it is painted at (→ Inks → Text contrast): the one
 * core's setting chooses (`sys.f.text-contrast`), else the device's.
 *
 * The painter is the one owner of `<html data-theme data-text-contrast>` and
 * of the design systems' sheets on the page. It adds every contributed system's sheet,
 * since each option's swatch and card are live samples of it, after every sheet
 * already on the page, so a system's blocks beat layer 1's; it drops the
 * sheet of a system nobody contributes any more; and it crossfades a change
 * of system or level like a change of theme, whoever writes the setting.
 *
 * It records what it painted, the id, its sheet and the level, in
 * `localStorage["kb-design-system"]`, which the blocking script in
 * `index.html` paints before first paint, so a non-default system does not
 * flash the default while the page boots and the graph loads. The record is
 * derived from the last paint and is never read as the choice.
 */
import { create } from "zustand";
import { textContrastChoice, type TextContrast } from "@kb/appearance";
import { extensionNodeId } from "@kb/model";
import type { Contribution } from "@kb/plugin";
import { currentContributions, subscribeUiKernel } from "@kb/ui-sdk";
import { DesignSystemPoint, shownDesignSystem, type DesignSystem } from "@kb/appearance-kit";
import { transitionTheme } from "@/lib/theme-transition";
import { useGraphStore } from "@/stores/graph.store";
import { usePrefsStore } from "@/stores/prefs.store";

// off-graph: GAP [[01M7F15JDXWWE5K8Y3KGA8ESME]]
export const PAINTED_STORAGE_KEY = "kb-design-system";
/** The attribute that names the system a `<style>` element is the sheet of. */
export const SHEET_ATTRIBUTE = "data-design-system";

const CORE = extensionNodeId("core");

interface DesignSystemState {
  /** The id `<html data-theme>` carries; empty while nothing has painted it. */
  readonly painted: string;
  /** The level `<html data-text-contrast>` carries; empty while nothing has painted it. */
  readonly textContrast: string;
}

/** What `<html>` carries as the page starts: the boot record's paint. */
const carried = (attribute: string): string =>
  typeof document === "undefined" ? "" : (document.documentElement.getAttribute(attribute) ?? "");

export const useDesignSystemStore = create<DesignSystemState>(() => ({
  painted: carried("data-theme"),
  textContrast: carried("data-text-contrast"),
}));

/** The sheet elements the painter has placed last in `<head>`. */
const placed = new WeakSet<Element>();

/**
 * One `<style>` per contributed system that has a sheet, holding it, and
 * none for a system no longer contributed. An element is moved last in
 * `<head>` once, when the painter first meets it (the boot record's
 * included), so a sheet the bundler added meanwhile cannot follow it.
 */
function syncSheets(contributed: readonly Contribution<DesignSystem>[]): void {
  const head = document.head;
  const sheets = new Map(
    contributed
      .filter(({ value }) => value.stylesheet !== "")
      .map(({ value }) => [value.key.id, value.stylesheet] as const),
  );
  const present = new Map<string, Element>();
  for (const element of head.querySelectorAll(`style[${SHEET_ATTRIBUTE}]`)) {
    const id = element.getAttribute(SHEET_ATTRIBUTE) ?? "";
    if (sheets.has(id) && !present.has(id)) present.set(id, element);
    else element.remove();
  }
  for (const [id, sheet] of sheets) {
    const element = present.get(id) ?? document.createElement("style");
    element.setAttribute(SHEET_ATTRIBUTE, id);
    if (element.textContent !== sheet) element.textContent = sheet;
    if (!placed.has(element)) {
      head.appendChild(element);
      placed.add(element);
    }
  }
}

/** Record the paint for the next boot; a write that fails leaves the boot to paint the default. */
function record(system: DesignSystem, textContrast: TextContrast): void {
  try {
    localStorage.setItem(
      PAINTED_STORAGE_KEY,
      JSON.stringify({ id: system.key.id, stylesheet: system.stylesheet, textContrast }),
    );
  } catch {
    // Quota / private mode: the next boot paints the default until the page does.
  }
}

let booted = false;
/** What was last asked to be painted, which a crossfade may still be on its way to: the system as contributed, and the level. */
let asked: { readonly system: DesignSystem; readonly textContrast: TextContrast } | null = null;

/**
 * Paint the page in the system shown now, at the level of text contrast in
 * force; nothing when both were asked for already. Until the graph has arrived
 * the choice is unknown, so what the boot record painted stands rather than
 * the default.
 */
function show(contributed: readonly Contribution<DesignSystem>[]): void {
  const { index } = useGraphStore.getState();
  if (index === null) return;
  const core = index.getNode(CORE)?.props;
  const shown = shownDesignSystem(contributed, core);
  if (shown === null) return;
  const textContrast = textContrastChoice(core, usePrefsStore.getState().moreContrast);
  if (asked?.system === shown.value && asked.textContrast === textContrast) return;
  asked = { system: shown.value, textContrast };
  record(shown.value, textContrast);
  const { id } = shown.value.key;
  const root = document.documentElement;
  const attributes = { "data-theme": id, "data-text-contrast": textContrast };
  const apply = () => {
    for (const [name, value] of Object.entries(attributes)) root.setAttribute(name, value);
    useDesignSystemStore.setState({ painted: id, textContrast });
  };
  const changes = Object.entries(attributes).some(
    ([name, value]) => root.getAttribute(name) !== value,
  );
  if (booted) transitionTheme(apply, changes);
  else {
    booted = true;
    apply();
  }
}

/**
 * The page's contributions moved: every contributed sheet on the page, then
 * the system shown. Core contributes its default whenever its plugins are
 * loaded, so nothing contributed means they are not yet: the boot record's
 * sheet stands.
 */
function paint(): void {
  if (typeof document === "undefined") return;
  const contributed = currentContributions(DesignSystemPoint);
  if (contributed.length === 0) return;
  syncSheets(contributed);
  show(contributed);
}

/**
 * Keep the page painted in the shown system: its sheets on every change to
 * the page's contributions, and the system and its text contrast on those,
 * on every change to the graph, which holds core's settings, and on what the
 * device asks for. Paints once now. Returns the unsubscribe.
 */
export function startDesignSystems(): () => void {
  const unsubscribeKernel = subscribeUiKernel(paint);
  const choose = () => {
    if (typeof document !== "undefined") show(currentContributions(DesignSystemPoint));
  };
  const unsubscribeGraph = useGraphStore.subscribe(choose);
  const unsubscribeDevice = usePrefsStore.subscribe(choose);
  paint();
  return () => {
    unsubscribeKernel();
    unsubscribeGraph();
    unsubscribeDevice();
  };
}
