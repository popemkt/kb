/**
 * What sync does about Trash (docs/research/2026-11-02-kb-routines-gcal.md →
 * Restart, crash and deletion): the engine over a real store, with Google in
 * memory. What is in Trash reads as deleted, so its copy in Google goes, and a
 * restore publishes it again, at the ids it had.
 */
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { present, type PropEntry } from "@kb/model";
import {
  makeFakeCalendar,
  readAccount,
  readCalendar,
  readSyncStatus,
  routineOption,
  ROUTINE_FIELDS as F,
  ROUTINE_TAGS as T,
} from "@kb/routines";
import { calendarBindingDigest, makeRoutineEngine, makeRoutineHost } from "@kb/routines-host";
import {
  bunFileSystemLayer,
  createStore,
  IN_PROCESS_WIRE,
  invoke,
  openKb,
  STORE_BACKENDS,
  type StoreBackend,
} from "@kb/runtime";
import { onWire } from "@kb/contracts";
import { trashSetting } from "@kb/test-kit";

const str = (field: string, v: string): PropEntry => ({ field, value: { t: "str", v } });
const ref = (field: string, v: string): PropEntry => ({ field, value: { t: "ref", v } });

/** A store with one account, its calendar, and two events there, one of them under a plan; and its engine. */
async function world(backend: StoreBackend) {
  const root = await mkdtemp(join(tmpdir(), "kb-routines-trash-"));
  await Effect.runPromise(createStore(root, backend).pipe(Effect.provide(bunFileSystemLayer)));
  const ctx = await openKb(root);
  const call = async (id: string, input: unknown) => {
    const receipt = await invoke(ctx, onWire(IN_PROCESS_WIRE, { id, input, approved: true }));
    if (receipt.status !== "succeeded") throw new Error(JSON.stringify(receipt));
  };
  const keep = (on: boolean) => invoke(ctx, trashSetting(on));
  await keep(true);
  const add = (id: string, parent: string | null, tags: string[], props: PropEntry[]) =>
    call("node.add", { id, text: id, parent, tags, props });
  await add("account", null, [T.account], [str(F.refreshToken, "sealed:token")]);
  await add(
    "calendar",
    null,
    [T.calendar],
    [
      ref(F.account, "account"),
      str(F.calendarId, "google"),
      ref(F.sync, routineOption("sync", "on")),
    ],
  );
  const onCalendar = [ref(F.calendar, "calendar"), str(F.at, "08:00")];
  await add(
    "gym",
    null,
    [T.routine],
    [...onCalendar, str(F.starts, "2026-11-03"), str(F.rrule, "FREQ=DAILY")],
  );
  await add(
    "done",
    "gym",
    [T.occurrence],
    [str(F.on, "2026-11-05"), ref(F.state, routineOption("state", "done"))],
  );
  await add("plan", null, [], []);
  await add("dentist", "plan", [T.routine], [...onCalendar, str(F.starts, "2026-11-04")]);

  const fake = makeFakeCalendar();
  const host = makeRoutineHost({
    root,
    invoke: (request) => Effect.promise(() => invoke(ctx, request)),
  });
  const nodeOf = (id: string) => present(ctx.index.stored.get(id), id);
  // What a person trusted is the calendar with its account: no other binding sends anything.
  const trusted = await Effect.runPromise(
    calendarBindingDigest({
      calendar: readCalendar(nodeOf("calendar")),
      account: readAccount(nodeOf("account")),
    }),
  );
  const engine = await Effect.runPromise(
    makeRoutineEngine({
      origin: "https://kb.test",
      runner: "trash-test",
      host: { ...host, trusted: (digest) => Effect.succeed(digest === trusted) },
      client: () => Effect.succeed(fake.port),
    }),
  );
  /** A pass over the store as it is now, with nothing left to settle. */
  const sync = () =>
    Effect.runPromise(
      engine.tail.pipe(Effect.andThen(engine.syncNow), Effect.andThen(engine.step)),
    );
  /** What Google shows of each event: whether it is on, or ended there. */
  const onGoogle = () =>
    Object.fromEntries(
      [...fake.events.values()]
        .filter(({ recurrence, title }) => title === "dentist" || recurrence.length > 0)
        .map(({ title, status, recurrence: [rule = ""] }) => [
          title,
          status !== "cancelled" && !rule.includes("UNTIL="),
        ]),
    );
  await sync();
  return {
    call,
    keep,
    sync,
    onGoogle,
    ids: () => [...fake.events.keys()].toSorted(),
    /** Put `count` more events on the calendar. */
    more: async (count: number) => {
      for (let at = 1; at <= count; at += 1)
        await add(
          `more-${at}`,
          null,
          [T.routine],
          [...onCalendar, str(F.starts, "2026-11-03"), str(F.rrule, "FREQ=DAILY")],
        );
    },
    says: () => {
      const { state, message } = readSyncStatus(nodeOf("calendar")) ?? {};
      return { state, message };
    },
    root,
  };
}

const WHOLE = { gym: true, dentist: true };
for (const backend of STORE_BACKENDS)
  test.each([
    ["an event", ["gym"], { ...WHOLE, gym: false }],
    ["what an event is under", ["plan"], { ...WHOLE, dentist: false }],
    ["a calendar", ["calendar"], { gym: false, dentist: false }],
    ["an account", ["account"], { gym: false, dentist: false }],
    ["a calendar and its account", ["account", "calendar"], { gym: false, dentist: false }],
  ])(
    `%s in Trash takes its copy from Google, and restored gives it back (${backend})`,
    async (_, going, left) => {
      const { call, sync, onGoogle, ids, root } = await world(backend);
      try {
        expect(onGoogle()).toEqual(WHOLE);
        const published = ids();
        for (const id of going) await call("node.delete", { id });
        await sync();
        expect(onGoogle()).toEqual(left);
        for (const id of going) await call("node.restore", { id });
        await sync();
        expect(onGoogle()).toEqual(WHOLE);
        // The same events, at their ids: none twice.
        expect(ids()).toEqual(published);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );

for (const backend of STORE_BACKENDS)
  test(`a calendar in Trash says that more endings than go at once are held (${backend})`, async () => {
    const { call, sync, more, onGoogle, says, root } = await world(backend);
    try {
      await more(5);
      await sync();
      const on = onGoogle();
      expect(says()).toEqual({ state: "synced", message: "" });
      await call("node.delete", { id: "calendar" });
      await sync();
      expect(onGoogle()).toEqual(on);
      expect(says()).toEqual({
        state: "error",
        message: "google: Deletion held: release required",
      });
      await call("node.restore", { id: "calendar" });
      await sync();
      expect(onGoogle()).toEqual(on);
      expect(says()).toEqual({ state: "synced", message: "" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

for (const backend of STORE_BACKENDS)
  test(`a calendar whose account is gone for good says so (${backend})`, async () => {
    const { call, keep, sync, onGoogle, says, root } = await world(backend);
    try {
      await keep(false);
      await call("node.delete", { id: "account" });
      await sync();
      // Its secrets went with it, so what Google holds stays there.
      expect(onGoogle()).toEqual(WHOLE);
      expect(says()).toEqual({ state: "error", message: "auth_needed" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
