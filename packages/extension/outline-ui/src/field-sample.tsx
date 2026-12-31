/** A field as the example row shows it. */
export function FieldSample({ name }: { readonly name: string }) {
  return (
    <span className="min-w-0 truncate">
      <span className="text-muted-foreground">{name}</span> value
    </span>
  );
}
