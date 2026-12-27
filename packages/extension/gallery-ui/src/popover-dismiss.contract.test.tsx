/**
 * The gallery's popovers, each run through the dismiss contract
 * (`dismissContract`, DESIGN-UI.md → Cross-surface polish → Popovers dismiss
 * one way): the sheet a part of the scene opens in.
 */
import { EMPTY_LOOK, libraryOf } from "@kb/gallery";
import { dismissContract, renderPopover } from "@kb/ui-test-kit";
import { updateDraft } from "./draft";
import { ComposerFrameContext, type ComposerFrame } from "./frame";
import { SceneSurface } from "./workflows/scene";

const FRAME: ComposerFrame = {
  listed: [],
  library: libraryOf([]),
  node: () => undefined,
  sources: [],
  saveInto: null,
  model: null,
  board: null,
  open: () => {},
};
const scene = (
  <ComposerFrameContext.Provider value={FRAME}>
    <SceneSurface params={{}} />
  </ComposerFrameContext.Provider>
);
const find = (selector: string) => () => document.querySelector(selector);
const trigger = (selector: string) => () => document.querySelector<HTMLElement>(selector);

dismissContract({
  "packages/extension/gallery-ui/src/workflows/scene.tsx": (host) => {
    updateDraft(() => EMPTY_LOOK);
    const card = trigger('[data-gallery-part="References"]');
    return {
      ...renderPopover(host, scene, find('[role="dialog"][aria-label="Choose References"]'), card),
      // The card is under the scrim, which is what a press closes the sheet by.
      trigger: trigger("[data-gallery-sheet-scrim]"),
    };
  },
});
