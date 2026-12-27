import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { Predicate } from "effect";
import type { StoreFingerprint } from "@kb/contracts";

/**
 * The JSONL store's fingerprint: a hash of exactly the bytes in `nodes.jsonl`.
 *
 * Content, not a stat, because the question it answers — "is this the store I
 * last saw?" — is about content. Size plus mtime misses a same-length write in
 * the same tick; a hash cannot, and it also treats every byte as meaningful,
 * unknown node keys and non-canonical edits included. The same bytes give the
 * same mark, so a write that restores earlier content is, correctly, that
 * earlier store.
 */
export function contentMark(body: string | Uint8Array): StoreFingerprint {
  return createHash("sha256").update(body).digest("hex");
}

/**
 * The one file a JSONL store is, and whether it is still there. A file that
 * is missing is the empty store, which nothing has written yet, until one was
 * there: then the store is gone (`EffectStore`), not empty.
 */
export class NodesFile {
  readonly path: string;
  #here: boolean;

  constructor(path: string, here = existsSync(path)) {
    this.path = path;
    this.#here = here;
  }

  /** The store was read from the file, or written to it. */
  found(): void {
    this.#here = true;
  }

  /** Whether there was a store here and its file is not there any more. */
  gone(): boolean {
    return this.#here && !existsSync(this.path);
  }

  /**
   * {@link contentMark} of the file. The empty store's for one nothing has
   * written; null, which compares equal to nothing, when the store is gone
   * or its file cannot be read.
   */
  mark(): StoreFingerprint | null {
    try {
      const mark = contentMark(readFileSync(this.path));
      this.found();
      return mark;
    } catch (err) {
      const missing = Predicate.hasProperty(err, "code") && err.code === "ENOENT";
      return missing && !this.#here ? contentMark("") : null;
    }
  }
}
