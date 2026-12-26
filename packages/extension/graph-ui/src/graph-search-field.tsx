import { useLayoutEffect } from "react";
import { CaretDownIcon, CaretUpIcon, XIcon } from "@phosphor-icons/react";
import { isCompositionKey } from "@kb/ui-sdk";
import type { GraphSearch } from "./graph-search";
import { ToolbarButton } from "./graph-toolbar-button";

/**
 * The graph's search box. Enter goes to the next match and Shift+Enter to
 * the previous, and so do its two buttons on a touch screen, whose keyboard
 * need not stay up; Escape anywhere in it forgets the search. It takes the
 * keyboard in the commit that opens it, and no key it reads reaches the
 * graph's own keys.
 */
export function GraphSearchField({ search }: { search: GraphSearch }) {
  const { inputRef } = search;
  useLayoutEffect(() => inputRef.current?.focus(), [inputRef]);
  return (
    <div
      className="flex min-w-0 flex-1 items-center gap-1"
      data-testid="graph-search"
      onKeyDown={(e) => {
        if (e.key !== "Escape" || isCompositionKey(e.nativeEvent)) return;
        e.stopPropagation();
        search.close();
      }}
    >
      <input
        ref={inputRef}
        type="text"
        enterKeyHint="search"
        value={search.query}
        onChange={(e) => search.type(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") return;
          e.stopPropagation();
          if (e.key !== "Enter" || isCompositionKey(e.nativeEvent)) return;
          e.preventDefault();
          search.step(e.shiftKey ? -1 : 1);
        }}
        aria-label="Search nodes"
        placeholder="Search nodes…"
        className="h-6 w-36 min-w-0 grow rounded-xs bg-transparent px-1.5 text-meta text-foreground placeholder:text-faint-foreground"
      />
      <span aria-live="polite" className="text-caption whitespace-nowrap text-faint-foreground">
        {search.count}
      </span>
      <div className="hidden pointer-coarse:flex">
        <ToolbarButton
          icon={<CaretUpIcon size={14} />}
          label="Previous match"
          disabled={search.found === 0}
          onClick={() => search.step(-1)}
        />
        <ToolbarButton
          icon={<CaretDownIcon size={14} />}
          label="Next match"
          disabled={search.found === 0}
          onClick={() => search.step(1)}
        />
      </div>
      <ToolbarButton icon={<XIcon size={12} />} label="Close search" onClick={search.close} />
    </div>
  );
}
