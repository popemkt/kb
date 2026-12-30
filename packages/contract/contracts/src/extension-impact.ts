import { z } from "zod";
import { FOOTPRINT_SOURCES } from "./footprint.ts";

const SeedKindSchema = z.enum(["view", "backdrop", "design system", "other"]);

export const SeedReferenceSchema = z.object({
  node: z.string(),
  target: z.string(),
  kind: SeedKindSchema,
});

const PluginImpactSchema = z.object({
  plugin: z.string(),
  source: z.enum(FOOTPRINT_SOURCES).exclude(["seed"]),
  keys: z.array(z.string()),
});

const ReferenceGroupSchema = z.object({ kind: SeedKindSchema, count: z.number().int().positive() });

export const LockCountsSchema = z.object({
  notes: z.number().int().nonnegative(),
  tags: z.array(z.string()),
  fields: z.array(z.string()),
  placed: z.number().int().nonnegative(),
});

export const ExtensionLockStateSchema = z.object({
  protected: LockCountsSchema.optional(),
  releasedAt: z.string().optional(),
  retained: LockCountsSchema.optional(),
});

export const ExtensionImpactSchema = z.object({
  name: z.string(),
  on: z.boolean(),
  blockedBy: z.array(z.string()),
  pauses: z.array(PluginImpactSchema),
  degrades: z.array(ReferenceGroupSchema),
  resumes: z.array(PluginImpactSchema),
  restores: z.array(ReferenceGroupSchema),
  unresolved: z.array(PluginImpactSchema),
  locks: ExtensionLockStateSchema.optional(),
});

export type LockCounts = z.infer<typeof LockCountsSchema>;
export type ExtensionLockState = z.infer<typeof ExtensionLockStateSchema>;
export type ExtensionImpact = z.infer<typeof ExtensionImpactSchema>;
export type SeedReference = z.infer<typeof SeedReferenceSchema>;
