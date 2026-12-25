import { useCallback, useState } from "react";
import type { Place } from "./marks";

/** What the pointer is on, the same value while it stays there, so a move within it draws nothing. */
export function useHovered(): readonly [Place | null, (place: Place | null) => void] {
  const [hovered, setHovered] = useState<Place | null>(null);
  const hover = useCallback(
    (next: Place | null) =>
      setHovered((was) => (was?.point === next?.point && was?.id === next?.id ? was : next)),
    [],
  );
  return [hovered, hover];
}
