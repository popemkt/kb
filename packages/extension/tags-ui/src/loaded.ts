/** The one chunk of the template's parts the page does not start with. */
import { loadPlans } from "@kb/tags";

export { add, update } from "./changes";
export { PreviewDialog } from "./preview";
export { TemplateUpdate } from "./update-button";

// A row typed into a template that is not made yet makes it, in the page first: at hand by then.
void loadPlans();
