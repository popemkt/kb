/** Every part of `parts`, depth first. */
export function* walk<P extends { readonly children?: readonly P[] }>(
  parts: readonly P[],
): Generator<P> {
  for (const part of parts) {
    yield part;
    if (part.children) yield* walk(part.children);
  }
}
