import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
import { z } from "zod";
import { requiresKey, type ActionSchema } from "../src/index.ts";

const ZodInput = z.object({
  id: z.string().min(1),
  note: z.string().optional(),
  limit: z.number().default(5),
  parent: z.string().nullable(),
});
const EffectInput = Schema.Struct({
  id: Schema.String,
  note: Schema.optionalKey(Schema.String),
});

const CASES: Readonly<Record<string, { schema: ActionSchema; keys: Record<string, boolean> }>> = {
  "a zod object": {
    schema: ZodInput,
    keys: { id: true, note: false, limit: false, parent: true, absent: false },
  },
  "a refined zod object": {
    schema: ZodInput.superRefine(() => undefined),
    keys: { id: true, note: false },
  },
  "a zod union": {
    schema: z.union([ZodInput, z.object({ id: z.string() })]),
    keys: { id: false },
  },
  "an Effect struct": {
    schema: Schema.toStandardJSONSchemaV1(Schema.toStandardSchemaV1(EffectInput)),
    keys: { id: true, note: false, absent: false },
  },
  "a schema that only parses": { schema: { parse: (input) => input }, keys: { id: false } },
};

describe("requiresKey", () => {
  for (const [name, { schema, keys }] of Object.entries(CASES)) {
    test(name, () => {
      const answers = Object.keys(keys).map((key) => [key, requiresKey(schema, key)]);
      expect(Object.fromEntries(answers)).toEqual(keys);
    });
  }
});
