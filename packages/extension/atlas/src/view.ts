import { Schema } from "effect";
import { viewKey } from "@kb/views";

/** Where the atlas is opened. */
export const ATLAS_PATH = "/atlas";

/** What the atlas is opened at: whose additions it shows, and the point it is open at. */
export const AtlasParams = Schema.Struct({
  by: Schema.optional(Schema.String),
  at: Schema.optional(Schema.String),
});
export type AtlasParams = typeof AtlasParams.Type;

/** `by` for the places nobody has added to: no plugin can be called this. */
export const NOBODY = "-";

/** The path the atlas is opened at `params` by: `/atlas[/by/<plugin>][/at/<point>]`. */
export function atlasPath({ by, at }: AtlasParams = {}): string {
  return [
    ATLAS_PATH,
    ...(by === undefined ? [] : ["by", encodeURIComponent(by)]),
    ...(at === undefined ? [] : ["at", encodeURIComponent(at)]),
  ].join("/");
}

/** The params `path` opens the atlas at, or null for a path that is not its own. */
export function matchAtlas(path: string): AtlasParams | null {
  const match = /^\/atlas(?:\/by\/([^/]+))?(?:\/at\/([^/]+))?\/?$/u.exec(path);
  if (match === null) return null;
  const [, by, at] = match;
  return {
    ...(by === undefined ? {} : { by: decodeURIComponent(by) }),
    ...(at === undefined ? {} : { at: decodeURIComponent(at) }),
  };
}

/** Every place a plugin can add to this kb, read from what is running. */
export const AtlasView = viewKey(
  "atlas.page",
  "Atlas",
  AtlasParams.annotate({
    description:
      "Every place a plugin can add to this kb: `by` a plugin shows what that one adds, `at` a point opens it.",
  }),
);
