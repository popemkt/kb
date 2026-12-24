/**
 * The caller's datalog is wrong: text that is not a query, a form the dialect
 * does not have, a variable nothing binds. Any other error a run throws is a
 * defect of the engine's own, so the two never read as one another at the
 * action boundary (`invalid_input` and `internal`).
 */
export class DatalogError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DatalogError";
  }
}
