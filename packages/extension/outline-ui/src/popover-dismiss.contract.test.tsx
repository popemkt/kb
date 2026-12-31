import { syncUiPlugins } from "@kb/ui-sdk";
import { dismissContract, renderPopover, testBrowserHost, testHostPlugin } from "@kb/ui-test-kit";
import { afterAll, beforeAll } from "vitest";
import { LayoutParts } from "./row-layout-editor";
import { fieldLayout } from "./field-drawing";
import { Scope } from "./layout-scope";
import { RowPlace } from "./row-place";
import { TextKeysEditor } from "./text-keys-editor";
import { arrangeKeys } from "./text-keys-session";

const layout = fieldLayout("field", "line", () => undefined);

beforeAll(() => syncUiPlugins([testHostPlugin(testBrowserHost())]));
afterAll(() => syncUiPlugins([]));

dismissContract({
  "packages/extension/outline-ui/src/text-keys-editor.tsx": (host) => {
    arrangeKeys();
    return renderPopover(
      host,
      <TextKeysEditor />,
      () => document.querySelector("[data-arrange-keys]"),
      null,
    );
  },
  "packages/extension/outline-ui/src/row-layout-editor.tsx": (host) =>
    renderPopover(
      host,
      <section data-arrange="">
        <LayoutParts
          field
          every
          arrange={() => layout}
          owners={[layout]}
          sourceOf={() => ({ text: "Outline", tags: [] })}
          example={{ name: "Due", tags: [], fields: [] }}
          onMove={() => undefined}
        />
      </section>,
      () => document.querySelector("[data-layout-options]"),
      () => document.querySelector<HTMLButtonElement>('[data-row-part="line.name"]'),
    ),
  "packages/extension/outline-ui/src/layout-scope.tsx": (host) =>
    renderPopover(
      host,
      <Scope field={undefined} tags={[]} />,
      () => document.querySelector('[role="dialog"][aria-label="Tags to arrange"]'),
      () => document.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]'),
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
