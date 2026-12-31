/** Shared by the row layout and the parts bundled families offer to it. */
export const ROW_PLACES = {
  gutter: "Left gutter",
  before: "Before",
  after: "After",
  right: "Right",
  end: "End",
  rightGutter: "Right gutter",
  under: "Under",
  below: "Below",
  out: "Left out",
} as const;

export function rowPart<T extends { label: string; places: readonly (keyof typeof ROW_PLACES)[] }>(
  value: T,
) {
  return {
    ...value,
    address: value.label + " · " + value.places.map((place) => ROW_PLACES[place]).join(", "),
  };
}
