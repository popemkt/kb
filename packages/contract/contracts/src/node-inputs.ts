import { z } from "zod";

/** One value a node write sets: a field, by name or id, and the value it gains. */
export const PropInputSchema = z.object({
  field: z.string(),
  value: z.union([
    z.object({ t: z.literal("str"), v: z.string() }),
    z.object({ t: z.literal("num"), v: z.number() }),
    z.object({ t: z.literal("bool"), v: z.boolean() }),
    z.object({ t: z.literal("ref"), v: z.string() }),
  ]),
});

/**
 * A write's leave to define each field it names that does not exist yet,
 * as `field.define` defines one, in the write's own transaction: a write
 * that fails leaves no field behind (`kb add --create`).
 */
export const CreateFieldsSchema = z
  .boolean()
  .optional()
  .describe(
    "define each field the write names that does not exist yet, as field.define does, in the same transaction",
  );

/**
 * `node.update`'s input: what one edit of a node says. It is a contract so
 * that whatever reads an update before it runs (days' untag interceptor)
 * reads it exactly as the action will.
 */
export const NodeUpdateInputSchema = z.object({
  id: z.string(),
  /** Replay saved properties and rows without applying tag rules again. */
  source: z.literal("restore").optional(),
  text: z.string().optional(),
  /** Refuse the entire update if this is no longer the node’s text. */
  expectedText: z.string().optional(),
  setProps: z.array(PropInputSchema).optional(),
  /** Require these fields (by name or id) to hold no values before this edit. */
  requireUnset: z.array(z.string()).optional(),
  /** Require these fields (by name or id) to hold a value before this edit. */
  requireSet: z.array(z.string()).optional(),
  unsetProps: z.array(z.object({ field: z.string(), value: z.unknown().optional() })).optional(),
  /** Move under this parent, or to the forest roots when null. */
  parent: z.string().nullable().optional(),
  /** Index in the target sibling group; the end when omitted on a move. */
  position: z.number().int().nonnegative().optional(),
  createFields: CreateFieldsSchema,
  /** Bypass sys.* write-guard (browse yes / break no). */
  force: z.boolean().optional(),
});
