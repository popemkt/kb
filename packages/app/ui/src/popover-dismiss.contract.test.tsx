/**
 * The shell's popovers, each run through the dismiss contract
 * (`dismissContract`, DESIGN-UI.md → Cross-surface polish → Popovers dismiss
 * one way): the add-a-ref picker, the pane switcher and an extension's
 * menu; and
 * those the shell hosts for its kits and families, which need its stores
 * to open: the ontology picker, a choice out of many and the outline's
 * frame filter; and the page head's folded crumbs.
 */
import { act } from "react";
import {
  FoldedCrumbs,
  NodeCommandPalette,
  useOutlineStore,
  ViewSettingsPopoverHost,
} from "@kb/outline-ui";
import { EnumSelect, OntologyPicker } from "@kb/ui-sdk";
import { dismissContract, renderPopover, UntilDismissed } from "@kb/ui-test-kit";
import { fixtureGraph } from "@/api/fixture-graph";
import { PaneSwitcher } from "@/components/layout/pane-switcher";
import { ExtensionActions } from "@/components/prefs/extension-card";
import { RefAddPopover } from "@/components/ontology/ref-add-popover";
import { useGraphStore } from "@/stores/graph.store";
import { useUiStore } from "@/stores/ui.store";

const noop = () => {};
const find = (selector: string) => () => document.querySelector(selector);
const trigger = (selector: string) => () => document.querySelector<HTMLElement>(selector);

dismissContract({
  "packages/app/ui/src/components/ontology/ref-add-popover.tsx": (host) =>
    renderPopover(
      host,
      <RefAddPopover
        trigger="add"
        title="Add a ref"
        candidates={[{ id: "n1", label: "One" }]}
        onPick={noop}
      />,
      find('div[role="dialog"][aria-label="Add a ref"]'),
      trigger('button[aria-haspopup="listbox"]'),
    ),
  "packages/kit/ui-sdk/src/components/enum-select.tsx": (host) =>
    renderPopover(
      host,
      <EnumSelect
        value="o1"
        options={Array.from({ length: 11 }, (_, i) => ({ value: `o${i}`, label: `Option ${i}` }))}
        onChange={noop}
      />,
      find("[data-option-panel]"),
      trigger('button[aria-haspopup="listbox"]'),
    ),
  "packages/app/ui/src/components/layout/pane-switcher.tsx": (host) =>
    renderPopover(
      host,
      <PaneSwitcher path="/" title="Home" onChoose={noop} />,
      find('[role="menu"][aria-label="Show in this pane"]'),
      trigger('button[aria-haspopup="menu"]'),
    ),
  "packages/app/ui/src/components/prefs/extension-card.tsx": (host) =>
    renderPopover(
      host,
      <ExtensionActions
        extension={{
          row: {
            name: "hello",
            label: "Hello",
            enabled: true,
            source: "/repo/.kb/extensions/hello.ts",
            origin: { kind: "own" },
            digest: `sha256:${"ab".repeat(32)}`,
            tags: [],
            declares: [],
            uses: [],
            injects: [],
            requiresContributions: [],
            referencedBy: [],
            provides: [],
            failures: [],
          },
          contributions: new Map(),
          nouns: new Map(),
          seeded: [],
        }}
        onReview={noop}
      />,
      find('[role="menu"][aria-label="More for Hello"]'),
      trigger('button[aria-label="More for Hello"]'),
    ),
  "packages/kit/ui-sdk/src/components/ontology-picker.tsx": (host) =>
    renderPopover(
      host,
      <OntologyPicker ontologies={[{ id: "o1", label: "Ont" }]} activeId={null} onSelect={noop} />,
      find('[role="listbox"][aria-label="Ontologies"]'),
      trigger('button[aria-label="Ontology"]'),
    ),
  "packages/extension/outline-ui/src/folded-crumbs.tsx": (host) =>
    renderPopover(
      host,
      <FoldedCrumbs
        folded={() => [
          { id: "a", text: "Daily notes" },
          { id: "b", text: "2026" },
        ]}
        onOpen={noop}
      />,
      find('[role="menu"][aria-label="Folded crumbs"]'),
      trigger('button[aria-haspopup="menu"]'),
    ),
  "packages/extension/outline-ui/src/node-command-palette.tsx": (host) => {
    useGraphStore.getState().hydrateFromWire(fixtureGraph.nodes, fixtureGraph.rev, "fixtures");
    const node = fixtureGraph.nodes[0]?.id ?? "";
    const row = document.createElement("div");
    row.setAttribute("data-menu-anchor", node);
    document.body.append(row);
    useOutlineStore.setState({ selectedNodeId: node, selectedInstanceKey: node });
    return renderPopover(
      host,
      <UntilDismissed>{(dismiss) => <NodeCommandPalette onClose={dismiss} />}</UntilDismissed>,
      find('[role="dialog"][aria-label="Node commands"]'),
      // A key or the bullet's menu gesture opens it, and a press on neither closes it.
      null,
    );
  },
  "packages/extension/outline-ui/src/view-settings-popover.tsx": async (host) => {
    useGraphStore.getState().hydrateFromWire(fixtureGraph.nodes, fixtureGraph.rev, "fixtures");
    const frame = fixtureGraph.nodes[0]?.id ?? "";
    // The filter opens beside the frame it filters: here, the frame's row.
    const row = document.createElement("div");
    row.setAttribute("data-node-block", "true");
    row.setAttribute("data-node-id", frame);
    document.body.append(row);
    const shown = renderPopover(
      host,
      <ViewSettingsPopoverHost />,
      find('[data-testid="view-settings-popover"]'),
      // Each frame's filter button opens its own frame's filter; the suite opens it by the store.
      null,
    );
    await act(async () => useUiStore.getState().setViewSettingsFrameId(frame));
    return {
      ...shown,
      unmount: () => {
        useUiStore.getState().setViewSettingsFrameId(null);
        shown.unmount();
      },
    };
  },
});
