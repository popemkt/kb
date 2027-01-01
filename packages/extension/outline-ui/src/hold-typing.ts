/**
 * Typing held for a row that is being made: until it is there, the focus is
 * still on what was pressed or edited before, and the letters are not for that.
 */
import { isPrintableKey } from "@kb/keybindings";

/** Hold what is typed on the page from now until `release`, which answers it. */
export function holdTyping(): { readonly release: () => string } {
  let typed = "";
  const hold = (event: KeyboardEvent): void => {
    if (event.ctrlKey || event.metaKey) return;
    if (isPrintableKey(event.key)) typed += event.key;
    else if (event.key === "Backspace") typed = typed.slice(0, -1);
    event.preventDefault();
    event.stopPropagation();
  };
  window.addEventListener("keydown", hold, true);
  return {
    release: () => {
      window.removeEventListener("keydown", hold, true);
      return typed;
    },
  };
}
