/**
 * The room a stage leaves what it draws. A stage's chrome floats over its
 * content (`stage-size.ts`), so what must be seen whole, a canvas's framed
 * items or a graph that cannot pan, is laid out in a part of the stage
 * nothing stands over. What stands there says so itself (`STAGE_CHROME`) and
 * is measured when the room is asked for. How much space a drawing keeps
 * from it, and which of the clear rooms suits it, are the drawing's own.
 */

/** A part of a stage, in the stage's own pixels. */
interface StageRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** Marks what stands over a stage: its tools, its panels, its bars, a legend. */
export const STAGE_CHROME = { "data-stage-chrome": "" } as const;

/** The boxes of what stands over `stage` now ({@link STAGE_CHROME}). */
export function coveredBy(stage: HTMLElement): readonly StageRect[] {
  const at = stage.getBoundingClientRect();
  return [...stage.querySelectorAll("[data-stage-chrome]")].map((part) => {
    const box = part.getBoundingClientRect();
    return {
      left: box.left - at.left,
      top: box.top - at.top,
      right: box.right - at.left,
      bottom: box.bottom - at.top,
    };
  });
}

/**
 * The rooms of `whole` that keep `gap` from every one of the `covered` boxes,
 * each as large as it can be: to the left of a box, to its right, above it or
 * under it. None where the boxes leave none.
 */
export function clearRooms(
  whole: StageRect,
  covered: readonly StageRect[],
  gap: number,
): readonly StageRect[] {
  let rooms: readonly StageRect[] = [whole];
  for (const box of covered) {
    const left = box.left - gap;
    const top = box.top - gap;
    const right = box.right + gap;
    const bottom = box.bottom + gap;
    rooms = rooms.flatMap((room) => {
      const apart =
        room.right <= left || room.left >= right || room.bottom <= top || room.top >= bottom;
      if (apart) return [room];
      return [
        { ...room, right: left },
        { ...room, left: right },
        { ...room, bottom: top },
        { ...room, top: bottom },
      ].filter((part) => part.right > part.left && part.bottom > part.top);
    });
  }
  return rooms;
}
