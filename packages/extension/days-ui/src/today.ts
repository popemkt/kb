/**
 * A day's node, as the page asks for it (DESIGN-UI.md → Days): the one the
 * page holds, or `ext.days.today` with the day where it is not there or is in
 * Trash, answered once the page's replica holds the node outside Trash, so a
 * caller can write under it at once.
 */
import { clockSampler } from "@kb/model";
import { dayKeyAt, DAYS_IDS, periodNodeOf, planDay, standsOn, TodayAnswerSchema } from "@kb/days";
import {
  browserHost,
  failureText,
  followToPage,
  navigate,
  Refused,
  toast,
  wordsOf,
  type SchemaIndex,
} from "@kb/ui-sdk";
import { nodePath } from "@kb/views";
import { Effect } from "effect";

/** The page's local day, `YYYY-MM-DD`. */
export function pageDay(): string {
  const sample = Effect.runSync(clockSampler)();
  return dayKeyAt(sample.nowMs, sample.timeZone) ?? "";
}

/** The node of `day` in the graph the page holds, if it is there. */
export function heldDay(schema: SchemaIndex, day: string): string | null {
  return periodNodeOf(schema.naming(DAYS_IDS.keyField), day);
}

/** Whether the page holds `id` outside Trash. */
function isLive(id: string): boolean {
  const schema = browserHost().schema();
  return schema.has(id) && schema.trashRootOf(id) === undefined;
}

/**
 * Whether today is in Trash, or would be made there: its week, its year or
 * the journal is. Only a person who asks for today brings it out.
 */
export function todayInTrash(): boolean {
  const schema = browserHost().schema();
  const nodes = {
    has: (id: string) => schema.has(id),
    get: (id: string) => schema.get(id),
    holding: (field: string) => schema.naming(field),
  };
  // What it would make is not read, so no id is minted for it.
  const place = standsOn(planDay(nodes, pageDay(), () => ""));
  return place !== null && !isLive(place);
}

/**
 * Once the page's replica holds `id` outside Trash: a node the family made or
 * brought out arrives through the page's live connection, however long a slow
 * machine or connection takes, so this waits for it, not for a clock. A caller
 * that must answer sooner bounds it with its own role's budget.
 */
function arrived(id: string): Promise<void> {
  const host = browserHost();
  if (isLive(id)) return Promise.resolve();
  return new Promise((resolve) => {
    const stop = host.subscribe(() => {
      if (!isLive(id)) return;
      stop();
      resolve();
    });
  });
}

/**
 * The node of `day` (`YYYY-MM-DD`): the one the page holds, which opens with
 * kb away too, else made by the server, or brought out of Trash, and answered
 * once it is in the page's replica. What came out is said here, whoever asked.
 * A day that is refused, or that kb is not there to make, rejects with
 * `Refused`, in words for the person (DESIGN.md → Provider roles).
 */
export async function dayNode(day: string): Promise<string> {
  const held = heldDay(browserHost().schema(), day);
  if (held !== null && isLive(held)) return held;
  const receipt = await browserHost().invoke(DAYS_IDS.todayAction, { day });
  if (receipt.status === "failed") throw new Refused(failureText(receipt));
  const { id, restored = [] } = TodayAnswerSchema.parse(receipt.output);
  await arrived(id);
  const names = restored.map(({ text }) => text);
  if (names.length > 0)
    toast(`Restored ${new Intl.ListFormat("en").format(names)} from Trash`, "info");
  return id;
}

/** Today's node, in the page's local day, made or brought out of Trash if need be. */
export function todayNode(): Promise<string> {
  return dayNode(pageDay());
}

/**
 * Open today's node in its page ({@link todayNode}), ready to be
 * written: the keyboard goes to the page (`followToPage`). When there is
 * none to open, the person is told why.
 */
export async function openToday(): Promise<void> {
  try {
    navigate(nodePath(await todayNode()));
    followToPage();
  } catch (cause) {
    toast(`Today did not open: ${wordsOf(cause)}`);
  }
}
