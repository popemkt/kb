import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { config } from "zod";
import english from "zod/v4/locales/en.js";
import { App } from "@/components/App";
import { startEscape } from "@/lib/escape";
import { startScrollbars } from "@/lib/scrollbars";
import { guardWaitingWrites } from "@/stores/connection";
import { startDesignSystems } from "@/stores/design-system.store";
import { initPrefs } from "@/stores/prefs.store";
import { keepEntryScroll } from "@/stores/pane-scroll";
import { followPageBuild, restoreCarried } from "@/stores/reload";
import interLatin from "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?url";
import "./index.css";

/** Preload the latin Inter Variable subset before React paint (CLS + FOIT). */
function preloadInterLatin() {
  if (typeof document === "undefined") return;
  if (document.querySelector('link[data-kb-font-preload="inter-latin"]')) return;
  const link = document.createElement("link");
  link.rel = "preload";
  link.as = "font";
  link.type = "font/woff2";
  link.crossOrigin = "anonymous";
  link.href = interLatin;
  link.dataset.kbFontPreload = "inter-latin";
  document.head.appendChild(link);
}

// zod gives itself its English words in a line the build drops, since zod
// declares that loading it does nothing. Without them every refused input is
// "Invalid input", with no reason (DESIGN-UI.md → Delivery, "In few files").
config(english());
preloadInterLatin();
// A tab left open across a release keeps working; it reloads only when the
// server speaks another wire protocol or a chunk is gone, once idle, and
// comes back where it was (`stores/reload`). The dev server's page is no
// build.
if (!import.meta.env.DEV) followPageBuild();
guardWaitingWrites();
restoreCarried();
keepEntryScroll();
initPrefs();
startDesignSystems();
// The motion painter paints once the graph has arrived, so it loads with
// it rather than with the page (DESIGN-UI.md → Motion options).
void import("@/stores/motion.store").then(({ startMotion }) => startMotion());
startScrollbars();
startEscape();

const el = document.getElementById("root");
if (!el) throw new Error("#root missing");

createRoot(el).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
