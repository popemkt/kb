/** What kb keeps of a file it read never outlives the file: the reading is the disk's, each time it is asked. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { fileReading, treeStanding } from "../src/file-state.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kb-file-state-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Run `effect` far enough on that what the test wrote has stood still long enough to be known by where it stands. */
const later = <A, E>(effect: Effect.Effect<A, E>): Promise<A> =>
  Effect.runPromise(
    TestClock.setTime(new Date("2100-01-01").getTime()).pipe(
      Effect.andThen(effect),
      Effect.provide(TestClock.layer()),
    ),
  );
const DAY = new Date("2026-01-01T00:00:00Z");

/** One change to the file at `path`, each leaving as much of the last state as it can. */
const CHANGES: Readonly<Record<string, { change: (path: string) => void; holds: string | null }>> =
  {
    "rewritten in place to the same size, its time put back": {
      change: (path) => {
        writeFileSync(path, "two");
        utimesSync(path, DAY, DAY);
      },
      holds: "two",
    },
    "replaced by a file of the same size and time": {
      change: (path) => {
        writeFileSync(`${path}.next`, "two");
        utimesSync(`${path}.next`, DAY, DAY);
        renameSync(`${path}.next`, path);
      },
      holds: "two",
    },
    "appended to": { change: (path) => appendFileSync(path, "!"), holds: "one!" },
    removed: { change: (path) => rmSync(path), holds: null },
  };

for (const [name, { change, holds }] of Object.entries(CHANGES))
  test(`a file ${name} is read again, and one that stands is not`, async () => {
    let decoded = 0;
    const read = fileReading((bytes) => {
      decoded++;
      return new TextDecoder().decode(bytes);
    });
    const path = join(dir, "held.json");
    expect(await later(read(path))).toBeNull();
    writeFileSync(path, "one");
    utimesSync(path, DAY, DAY);
    for (let ask = 0; ask < 3; ask++) expect(await later(read(path))).toBe("one");
    expect(decoded).toBe(1);
    change(path);
    expect(await later(read(path))).toBe(holds);
  });

test("a file rewritten faster than its clock ticks is never answered from before", () => {
  const read = fileReading((bytes) => new TextDecoder().decode(bytes));
  const path = join(dir, "busy.json");
  for (let round = 0; round < 500; round++) {
    const text = round % 2 === 0 ? "even" : "odd!";
    writeFileSync(path, text);
    expect(Effect.runSync(read(path))).toBe(text);
  }
});

test("a file that cannot be read fails; it does not read as an absent one", () => {
  const read = fileReading((bytes) => bytes.length);
  expect(Effect.runSync(Effect.exit(read(dir)))._tag).toBe("Failure");
});

const TREE_CHANGES: Readonly<Record<string, (tree: string) => void>> = {
  "a file rewritten to the same size, its time put back": (tree) => {
    writeFileSync(join(tree, "deep", "b.md"), "B");
    utimesSync(join(tree, "deep", "b.md"), DAY, DAY);
  },
  "a file added": (tree) => writeFileSync(join(tree, "deep", "c.md"), "c"),
  "a file removed": (tree) => rmSync(join(tree, "deep", "b.md")),
  "a file renamed": (tree) => renameSync(join(tree, "a.ts"), join(tree, "z.ts")),
  "a file made executable": (tree) => chmodSync(join(tree, "a.ts"), 0o755),
  "a file replaced by a link to one like it": (tree) => {
    renameSync(join(tree, "a.ts"), join(dir, "a.ts"));
    symlinkSync(join(dir, "a.ts"), join(tree, "a.ts"));
  },
  "the tree replaced by a link to one like it": (tree) => {
    renameSync(tree, `${tree}-moved`);
    symlinkSync(`${tree}-moved`, tree);
  },
};

for (const [name, change] of Object.entries(TREE_CHANGES))
  test(`a tree stands where it did until it has ${name}`, async () => {
    const tree = join(dir, "tree");
    mkdirSync(join(tree, "deep"), { recursive: true });
    writeFileSync(join(tree, "a.ts"), "a");
    writeFileSync(join(tree, "deep", "b.md"), "b");
    const at = await later(treeStanding(tree));
    expect(at).not.toBeNull();
    expect(await later(treeStanding(tree))).toBe(at);
    change(tree);
    expect(await later(treeStanding(tree))).not.toBe(at);
  });

test("a tree that is missing, or changed just now, has no standing to rely on", async () => {
  const tree = join(dir, "tree");
  expect(await later(treeStanding(tree))).toBeNull();
  mkdirSync(tree);
  expect(Effect.runSync(treeStanding(tree))).toBeNull();
});
