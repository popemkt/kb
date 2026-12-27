import { z } from "zod";
import { create } from "zustand";
import {
  type Appearance,
  appearanceOf,
  hasText,
  type Prefs,
  SIDEBAR_REGION_SELECTOR,
  type ThemePref,
  THEMES,
  useNarrowViewport,
  type WidthPref,
  WIDTHS,
} from "@kb/ui-sdk";
import { useUiStore } from "@/stores/ui.store";
import { transitionTheme } from "@/lib/theme-transition";

/**
 * Device-level preferences (DESIGN-RESKIN §1.7): theme / width, the
 * sidebar, and which Settings sections are open.
 * Persisted to localStorage["kb-prefs"] — device concern, never repo data.
 * index.html carries a blocking script that reads the same key pre-paint.
 */

// off-graph: device-local — theme, width, the sidebar and which Settings sections are open belong to the device a person reads on
export const PREFS_STORAGE_KEY = "kb-prefs";

/**
 * `showAllFields` used to live here as one device-wide switch. Debug field
 * visibility is per node now (`stores/debug-fields.store`), so a stale key in
 * an existing payload is ignored on read and dropped on the next write.
 *
 * `enabledPlugins` went the same way: whether an optional extension is on is
 * the server's decision now (`extension.switch`), not the device's. So did
 * the page-head backdrop's three keys (`headerBackdrop`, `backdropStrength`,
 * `backdropDirection`): they are core's settings now (`sys.f.backdrop*`).
 * So did `designSystem`: which design system paints the page is core's
 * setting now (`sys.f.design-system`).
 */

/** Default open on large viewports; closed on narrow (first visit / missing key). */
export function defaultSidebarOpen(
  widthPx: number | null = typeof window !== "undefined" ? window.innerWidth : null,
): boolean {
  // `?? 1024` (not `=== null`): happy-dom leaves window.innerWidth undefined,
  // which the `number | null` annotation does not admit but the runtime does.
  return (widthPx ?? 1024) >= 1024;
}

export const DEFAULT_PREFS: Prefs = {
  theme: "system",
  width: "centered",
  sidebarOpen: true,
  settingsFolds: {},
};

/**
 * The stored payload is untrusted text. Each field falls back on its own, so
 * one unreadable value cannot reset the rest.
 */
const StoredPrefsSchema = z.object({
  theme: z.enum(THEMES).catch(DEFAULT_PREFS.theme),
  width: z.enum(WIDTHS).catch(DEFAULT_PREFS.width),
  sidebarOpen: z.boolean().optional().catch(undefined),
  settingsFolds: z.record(z.string(), z.boolean()).catch(DEFAULT_PREFS.settingsFolds).optional(),
});

/** The persisted preferences out of anything that carries them (the store state). */
function prefsOf(source: Prefs): Prefs {
  return {
    theme: source.theme,
    width: source.width,
    sidebarOpen: source.sidebarOpen,
    settingsFolds: source.settingsFolds,
  };
}

/** Parse a raw localStorage payload; unknown values fall back to defaults. */
export function loadPrefs(
  raw: string | null,
  viewportWidth: number | null = typeof window !== "undefined" ? window.innerWidth : null,
): Prefs {
  if (!hasText(raw)) {
    return { ...DEFAULT_PREFS, sidebarOpen: defaultSidebarOpen(viewportWidth) };
  }
  try {
    const parsed = StoredPrefsSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) {
      return { ...DEFAULT_PREFS, sidebarOpen: defaultSidebarOpen(viewportWidth) };
    }
    return {
      ...parsed.data,
      sidebarOpen: parsed.data.sidebarOpen ?? defaultSidebarOpen(viewportWidth),
      settingsFolds: parsed.data.settingsFolds ?? DEFAULT_PREFS.settingsFolds,
    };
  } catch {
    return { ...DEFAULT_PREFS, sidebarOpen: defaultSidebarOpen(viewportWidth) };
  }
}

/** Resolve the effective dark flag from the theme pref + system preference. */
export function resolveDark(theme: ThemePref, systemDark: boolean): boolean {
  if (theme === "dark") return true;
  if (theme === "light") return false;
  return systemDark;
}

const SYSTEM_DARK = "(prefers-color-scheme: dark)";
const FORCED_COLORS = "(forced-colors: active)";
const MORE_CONTRAST = "(prefers-contrast: more)";

/** What the device answers `media` now. */
function deviceSays(media: string): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia(media).matches;
}

const systemPrefersDark = () => deviceSays(SYSTEM_DARK);

/**
 * Push prefs onto <html>: the .dark class and the data-width attribute.
 * `data-theme` is the design-system painter's (`stores/design-system.store`),
 * since which system it names depends on what is contributed.
 */
export function applyPrefs(prefs: Prefs, systemDark = systemPrefersDark()) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.classList.toggle("dark", resolveDark(prefs.theme, systemDark));
  root.setAttribute("data-width", prefs.width);
}

function readStored(): Prefs {
  if (typeof localStorage === "undefined") return { ...DEFAULT_PREFS };
  try {
    return loadPrefs(localStorage.getItem(PREFS_STORAGE_KEY));
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

function writeStored(prefs: Prefs) {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefsOf(prefs)));
  } catch {
    // Quota / private mode — prefs stay in-memory for this session.
  }
}

interface PrefsState extends Prefs {
  /** Live device signal, never persisted as an intentional preference. */
  systemDark: boolean;
  /** Live device signal: its own palette is over the page's (forced colours). */
  forcedColors: boolean;
  /** Live device signal: it asks for more contrast, which text contrast answers while no level is chosen. */
  moreContrast: boolean;
  setTheme: (theme: ThemePref) => void;
  setWidth: (width: WidthPref) => void;
  setSidebarOpen: (open: boolean) => void;
  toggleSidebar: () => void;
  /** Remember Settings section `id` open or closed on this device. */
  setSettingsFold: (id: string, open: boolean) => void;
}

export const usePrefsStore = create<PrefsState>((set, get) => {
  const commit = (patch: Partial<Prefs>) => {
    set(patch);
    const prefs = prefsOf(get());
    writeStored(prefs);
    applyPrefs(prefs);
  };
  return {
    ...readStored(),
    systemDark: systemPrefersDark(),
    forcedColors: deviceSays(FORCED_COLORS),
    moreContrast: deviceSays(MORE_CONTRAST),
    setTheme: (theme) => {
      const dark = resolveDark(theme, systemPrefersDark());
      const changesAppearance =
        typeof document !== "undefined" &&
        document.documentElement.classList.contains("dark") !== dark;
      transitionTheme(() => commit({ theme }), changesAppearance);
    },
    setWidth: (width) => commit({ width }),
    setSidebarOpen: (sidebarOpen) => commit({ sidebarOpen }),
    toggleSidebar: () => commit({ sidebarOpen: !get().sidebarOpen }),
    setSettingsFold: (id, open) =>
      commit({ settingsFolds: { ...get().settingsFolds, [id]: open } }),
  };
});

let lastAppearance: Appearance | null = null;

/**
 * The page's appearance: what the painter painted (its design system and
 * level of text contrast), or the device's own colours, in `state`'s light or
 * dark. The same object while its key holds, so a reader that compares by identity (a
 * selector, `useSyncExternalStore`, a memo) sees a change only when there was
 * one.
 */
export function appearanceIn(
  { painted, textContrast }: { readonly painted: string; readonly textContrast: string },
  state: Pick<PrefsState, "theme" | "systemDark" | "forcedColors">,
): Appearance {
  const next = appearanceOf(
    state.forcedColors ? "forced-colors" : painted,
    resolveDark(state.theme, state.systemDark),
    textContrast,
  );
  if (lastAppearance === null || lastAppearance.key !== next.key) {
    lastAppearance = next;
    return next;
  }
  return lastAppearance;
}

/**
 * The left-rail toggle's state and gesture, for the primitive that renders it
 * (`components/ui/sidebar-toggle`).
 *
 * Two headers render that button — the shell's and the graph page's — so the
 * wiring has one home. The focus hand-off lives here rather than in the button
 * because it is about the panel going away, not about the button: collapsing a
 * sidebar that holds focus would otherwise drop focus on the document.
 */
export function useSidebarToggle(): {
  open: boolean;
  onToggle: (button: HTMLButtonElement | null) => void;
} {
  const narrow = useNarrowViewport();
  const docked = usePrefsStore((s) => s.sidebarOpen);
  const overlay = useUiStore((s) => s.sidebarOverlayOpen);
  const open = sidebarOpenOf(narrow, docked, overlay);
  return { open, onToggle: (button) => toggleSidebarFrom(narrow, open, button) };
}

/**
 * Whether the left rail is open. Wide, the sidebar docks and its open state
 * is the device preference; narrow, it floats over the page and opens only
 * for this visit.
 */
function sidebarOpenOf(narrow: boolean, docked: boolean, overlay: boolean): boolean {
  return narrow ? overlay : docked;
}

/** Toggle the left rail from its button, which was drawn with the rail `open`. */
function toggleSidebarFrom(narrow: boolean, open: boolean, button: HTMLButtonElement | null): void {
  const focusedInSidebar = document.activeElement?.closest(SIDEBAR_REGION_SELECTOR);
  if (narrow) useUiStore.getState().setSidebarOverlayOpen(!open);
  else usePrefsStore.getState().toggleSidebar();
  if (open && focusedInSidebar) {
    requestAnimationFrame(() => button?.focus());
  }
}

/**
 * One-time boot wiring: apply stored prefs, follow the OS theme while in
 * "system", and sync edits from other tabs. Call from main.tsx.
 */
export function initPrefs() {
  if (typeof window === "undefined") return;
  const current = () => prefsOf(usePrefsStore.getState());
  usePrefsStore.setState({ systemDark: systemPrefersDark() });
  applyPrefs(current());

  if (typeof window.matchMedia === "function") {
    window.matchMedia(SYSTEM_DARK).addEventListener("change", (e) => {
      usePrefsStore.setState({ systemDark: e.matches });
      applyPrefs(current(), e.matches);
    });
    window.matchMedia(FORCED_COLORS).addEventListener("change", (e) => {
      usePrefsStore.setState({ forcedColors: e.matches });
    });
    window.matchMedia(MORE_CONTRAST).addEventListener("change", (e) => {
      usePrefsStore.setState({ moreContrast: e.matches });
    });
  }

  window.addEventListener("storage", (e) => {
    if (e.key !== PREFS_STORAGE_KEY) return;
    usePrefsStore.setState(loadPrefs(e.newValue));
    applyPrefs(current());
  });
}
