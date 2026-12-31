import { dismissContract, renderPopover } from "@kb/ui-test-kit";
import { LayoutParts } from "./row-layout-editor";
import { fieldLayout } from "./field-drawing";
import { RowPlace } from "./row-place";

dismissContract({
  "packages/extension/outline-ui/src/row-layout-editor.tsx": (host) =>
    renderPopover(
      host,
      <section data-arrange="">
        <LayoutParts
          field
          withSlots
          sources={new Map()}
          layout={fieldLayout("field", "line", () => undefined)}
          say={() => {}}
          onMove={() => {}}
        />
      </section>,
      () => document.querySelector("[data-layout-options]"),
      () => document.querySelector<HTMLButtonElement>('[data-row-part="line.name"]'),
    ),
  "packages/extension/outline-ui/src/row-place.tsx": (host) =>
    renderPopover(
      host,
      <RowPlace
        place="end"
        limited
        parts={["One", "Two", "Three"].map((label) => ({
          id: label,
          label,
          content: <button type="button">{label}</button>,
          quiet: false,
          required: false,
        }))}
      />,
      () => document.querySelector('[role="dialog"][aria-label="1 more"]'),
      () => document.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]'),
    ),
});
