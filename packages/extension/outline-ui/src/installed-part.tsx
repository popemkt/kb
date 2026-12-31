import type { ComponentType } from "react";
import { iconOf, type IconName, type OutlineNode } from "@kb/ui-sdk";
import { isDestination, type LayoutPart, type Place } from "./row-layout";
import { Action } from "./row-drawing";
import type { RowPart } from "./row-plan";

interface Subject {
  readonly row: OutlineNode;
  readonly place: Place;
  readonly locked: boolean;
}

type Form =
  | { readonly text: string | ((subject: Subject) => string | null) }
  | { readonly icon: IconName; readonly action: (subject: Subject) => void | Promise<void> }
  | { readonly Component: ComponentType<Subject>; readonly kind?: "button" | "info" };

export type OfferedPart = Pick<LayoutPart, "label" | "places" | "when"> & Form;

export interface Button {
  readonly label: string;
  readonly icon: ReturnType<typeof iconOf>;
  readonly run: () => void | Promise<void>;
}

export type ButtonFor = (subject: Subject) => Button | null;

/** Snapshot the public form once, including the array itself. A getter can
 * throw at any step. The plan and the layout editor share this boundary. */
export function installedPart(part: OfferedPart | RowPart): RowPart | undefined {
  try {
    if ("draw" in part || "atRest" in part) return undefined;
    const { label, places, when } = part;
    if (typeof label !== "string" || !Array.isArray(places)) return undefined;
    const [first, ...rest] = places;
    if (
      ![first, ...rest].every(
        (name) => typeof name === "string" && isDestination(name) && name !== "out",
      )
    )
      return undefined;
    const layout: LayoutPart = {
      label,
      places: [first, ...rest],
      when: when === "point" ? "point" : "always",
    };
    if (["text", "action", "Component"].filter((key) => key in part).length !== 1) return undefined;
    if ("text" in part) {
      const { text } = part;
      if (typeof text !== "string" && typeof text !== "function") return undefined;
      return {
        ...layout,
        draw: ({ shown, locked }, _, place) => {
          const value = typeof text === "string" ? text : text({ row: shown, place, locked });
          return typeof value === "string" && value.trim() ? value : null;
        },
      };
    }
    if ("action" in part) {
      const { action } = part;
      if (typeof action !== "function") return undefined;
      const icon = iconOf(label, part.icon);
      const button: ButtonFor = (subject) =>
        subject.locked ? null : { label, icon, run: () => action(subject) };
      return {
        ...layout,
        button,
        icon,
        kind: "button",
        draw: ({ shown, locked }, _, place) => {
          const available = button({ row: shown, place, locked });
          return available && <Action {...available} />;
        },
      };
    }
    const { Component } = part;
    if (!componentType(Component)) return undefined;
    return {
      ...layout,
      kind: part.kind === "button" ? "button" : "info",
      draw: ({ shown, locked }, _, place) => (
        <Component row={shown} place={place} locked={locked} />
      ),
    };
  } catch {
    return undefined;
  }
}

/** React also represents lazy and memoized components as objects. */
function componentType(value: unknown) {
  return (
    typeof value === "function" ||
    (typeof value === "object" && value !== null && "$$typeof" in value)
  );
}
