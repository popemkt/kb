/**
 * Taking a value that already is what a struct schema decodes it to, without
 * decoding it. The schema's own parser builds every value again, which is
 * most of what reading a store would cost; asking first costs a few
 * comparisons a field.
 *
 * What is asked is read off the schema once ({@link decodedForm}), so the
 * shape is stated in one place: a field added to the schema is asked about
 * with no edit here, and a part of a schema this file does not know how to
 * ask about throws when the form is made, never when a value is read.
 */
import { Predicate, type Schema } from "effect";
import {
  isArrays,
  isBoolean,
  isLiteral,
  isNumber,
  isObjects,
  isString,
  isUnion,
  type Arrays,
  type AST,
  type Check,
  type Objects,
  type Union,
} from "effect/SchemaAST";

/**
 * What one part of a schema asks of a value: the `typeof` it must have, where
 * that says it all, or a function. A value further in than the struct's own
 * fields must have its keys in the schema's order too, as a decode leaves
 * them.
 */
type Asked = string | ((value: unknown) => boolean);

function admits(asked: Asked, value: unknown): boolean {
  return typeof asked === "string" ? typeof value === asked : asked(value);
}

type Fields = Readonly<Record<string, unknown>>;

function isFields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const NO_OPTIONS = {};

function passes(filter: Check<unknown>, value: unknown, ast: AST): boolean {
  return Predicate.isTagged(filter, "Filter")
    ? filter.run(value, ast, NO_OPTIONS) === undefined
    : filter.checks.every((each) => passes(each, value, ast));
}

function unread(part: string): Error {
  return new Error(`decoded form: cannot ask about a schema's ${part}`);
}

function askedBy(ast: AST): Asked {
  if (ast.encoding !== undefined) throw unread("transformation");
  const shape = shapeOf(ast);
  const { checks } = ast;
  if (checks === undefined) return shape;
  return (value) => {
    if (!admits(shape, value)) return false;
    for (const filter of checks) if (!passes(filter, value, ast)) return false;
    return true;
  };
}

function shapeOf(ast: AST): Asked {
  if (isString(ast)) return "string";
  if (isNumber(ast)) return "number";
  if (isBoolean(ast)) return "boolean";
  if (isArrays(ast)) return listShape(ast);
  if (isObjects(ast)) return recordShape(ast);
  if (isUnion(ast)) return taggedShape(ast);
  throw unread(ast._tag);
}

/** A list of any length, each item what the one rest element says. */
function listShape({ elements, rest: [item, ...more] }: Arrays): Asked {
  if (item === undefined || more.length > 0 || elements.length > 0) throw unread("tuple");
  const asked = askedBy(item);
  return (value) => {
    if (!Array.isArray(value)) return false;
    for (const each of value) if (!admits(asked, each)) return false;
    return true;
  };
}

/** Any string keys, each holding what the one index signature says. */
function recordShape({ indexSignatures: [every, ...more], propertySignatures }: Objects): Asked {
  if (every === undefined || more.length > 0 || propertySignatures.length > 0)
    throw unread("struct inside another");
  const asked = askedBy(every.type);
  return (value) => {
    if (!isFields(value)) return false;
    for (const key in value) if (!admits(asked, value[key])) return false;
    return true;
  };
}

/** One of several pairs told apart by a literal: `{t: "a", v: …}`, those two keys in that order. */
function taggedShape({ types }: Union): Asked {
  const pairs = types.map((type) => {
    const [tag, held, ...more] = isObjects(type) ? type.propertySignatures : [];
    if (tag === undefined || !isLiteral(tag.type) || held === undefined || more.length > 0)
      throw unread("union of anything but tagged pairs");
    return { tag: tag.name, held: held.name, literal: tag.type.literal, asked: askedBy(held.type) };
  });
  const { tag, held } = pairs[0] ?? {};
  if (typeof tag !== "string" || typeof held !== "string")
    throw unread("union with no string keys");
  if (pairs.some((pair) => pair.tag !== tag || pair.held !== held))
    throw unread("union of pairs with different keys");
  const byTag = new Map<unknown, Asked>(pairs.map(({ literal, asked }) => [literal, asked]));
  return (value) => {
    if (!isFields(value)) return false;
    let next: string | undefined = tag;
    for (const key in value) {
      if (key !== next) return false;
      next = key === tag ? held : undefined;
    }
    const asked = byTag.get(value[tag]);
    return next === undefined && asked !== undefined && admits(asked, value[held]);
  };
}

/**
 * How to take a value `schema`, a struct, decodes to itself: answers it with
 * its keys in the schema's order, as the decode would, and everything inside
 * it as given; undefined for any other value, which is the decode's to answer
 * or to refuse. A value with a key the schema does not name is one of those:
 * what becomes of such a key is for the schema's parse options to say.
 */
export function decodedForm<A extends object>(
  schema: Schema.Codec<A>,
): (value: unknown) => A | undefined {
  const { ast } = schema;
  if (!isObjects(ast) || ast.indexSignatures.length > 0 || ast.checks !== undefined)
    throw unread("anything but a plain struct");
  const fields = ast.propertySignatures.map(({ name, type }) => {
    if (typeof name !== "string") throw unread("symbol key");
    return { name, optional: type.context?.isOptional === true, asked: askedBy(type) };
  });
  /** Takes `value`'s fields into `taken`, an empty object, in the schema's order; false when that is not all of `value`, or one is not as decoded. */
  const takes = (taken: Record<string, unknown>, value: Fields): taken is typeof taken & A => {
    for (const { name, optional, asked } of fields) {
      const held = value[name];
      if (held === undefined && optional && !Object.hasOwn(value, name)) continue;
      if (!admits(asked, held)) return false;
      taken[name] = held;
    }
    for (const key in value) if (!Object.hasOwn(taken, key)) return false;
    return true;
  };
  return (value) => {
    const taken = {};
    return isFields(value) && takes(taken, value) ? taken : undefined;
  };
}
