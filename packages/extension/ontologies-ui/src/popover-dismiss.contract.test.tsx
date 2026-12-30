import { dismissContract, renderPopover } from "@kb/ui-test-kit";
import { OntologyPicker } from "./ontology-picker";
import { RefAddPopover } from "./ref-add-popover";
const noop = () => {};
const find = (selector: string) => () => document.querySelector(selector);
const trigger = (selector: string) => () => document.querySelector<HTMLElement>(selector);
dismissContract({
  "packages/extension/ontologies-ui/src/ref-add-popover.tsx": (host) =>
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
  "packages/extension/ontologies-ui/src/ontology-picker.tsx": (host) =>
    renderPopover(
      host,
      <OntologyPicker ontologies={[{ id: "o1", label: "Ont" }]} activeId={null} onSelect={noop} />,
      find('[role="listbox"][aria-label="Ontologies"]'),
      trigger('button[aria-label="Ontology"]'),
    ),
});
