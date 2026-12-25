import { useRef } from "react";
import { ListIcon } from "@phosphor-icons/react";
import { HeaderButton } from "@/lib/header-button";

export interface SidebarToggleProps {
  open: boolean;
  /**
   * Receives the button itself, so a caller whose collapsing region held focus
   * can hand focus back to it instead of dropping it on the document.
   */
  onToggle: (button: HTMLButtonElement | null) => void;
}

/**
 * The one left-rail toggle, in the shell's header, which every page is
 * drawn under. It takes the flag and the gesture as props —
 * `useSidebarToggle` on the prefs store owns both.
 */
export function SidebarToggle({ open, onToggle }: SidebarToggleProps) {
  const ref = useRef<HTMLButtonElement>(null);
  return (
    <HeaderButton
      label={open ? "Collapse sidebar" : "Expand sidebar"}
      aria-expanded={open}
      onClick={() => onToggle(ref.current)}
      ref={ref}
    >
      <ListIcon size={15} />
    </HeaderButton>
  );
}
