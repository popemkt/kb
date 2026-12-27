/**
 * What `record` itself holds under `name`, when the name comes from outside
 * the code: a field's id, a function a query calls. Never what every object
 * inherits, as `constructor` and `toString` are.
 */
export function own<T>(
  record: Readonly<Record<string, T>> | undefined,
  name: string,
): T | undefined {
  return record !== undefined && Object.hasOwn(record, name) ? record[name] : undefined;
}
