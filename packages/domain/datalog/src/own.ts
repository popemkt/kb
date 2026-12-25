/** What `record` itself holds under `name`, a name a query wrote; never what every object inherits, as `constructor` is. */
export const own = <T>(record: Readonly<Record<string, T>>, name: string): T | undefined =>
  Object.hasOwn(record, name) ? record[name] : undefined;
