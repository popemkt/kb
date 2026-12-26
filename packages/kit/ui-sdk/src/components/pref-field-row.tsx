import type { ComponentProps, ReactNode } from "react";
import { FieldRow } from "./field-row";

/**
 * A settings row: the same `FieldRow` anatomy at depth −1, so a setting and
 * an outline field agree on label, icon slot and value box while the
 * setting's row carries no indent and no border.
 */
export function PrefFieldRow({
  icon,
  label,
  children,
}: {
  icon: ComponentProps<typeof FieldRow>["icon"];
  label: string;
  children: ReactNode;
}) {
  return (
    <FieldRow depth={-1} icon={icon} label={label}>
      {children}
    </FieldRow>
  );
}
