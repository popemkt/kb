/**
 * What a query answers when its rows name no node: a stage and how many are
 * in it, every name used. The rows are the answer, so they are read as they
 * are, a table of the query's own columns, by the names a chart of the same
 * query reads them by (`queryRecords`). No row is a node, so none is opened,
 * edited or added here.
 */
import {
  cn,
  KB_TEXT_CLASS,
  MdView,
  OutlineLine,
  queryRecords,
  refLookOf,
  useFollow,
  useGraphRead,
} from "@kb/ui-sdk";
import { formatNumber } from "./number-format";
import { RowsInSteps } from "./rows-in-steps";

/** Rows shown at first, and how many more each "Show more" shows. */
const ROWS_SHOWN = 100;

/** One value: text as text reads anywhere, a number on the column's end, as a table's are. */
function Value({ value }: { readonly value: unknown }) {
  const { schema } = useGraphRead();
  const follow = useFollow();
  if (typeof value === "number") {
    return (
      <td data-align="right" className="tabular-nums">
        {formatNumber(value)}
      </td>
    );
  }
  if (typeof value === "string") {
    return (
      <td>
        <MdView text={value} refs={refLookOf(schema)} onFollow={follow} />
      </td>
    );
  }
  return <td>{value === null || value === undefined ? null : JSON.stringify(value)}</td>;
}

export function QueryValues({
  edn,
  rows,
  depth,
}: {
  readonly edn: string;
  readonly rows: readonly (readonly unknown[])[];
  readonly depth: number;
}) {
  const { columns, records } = queryRecords(edn, rows);
  return (
    <RowsInSteps
      rows={records}
      first={ROWS_SHOWN}
      more={ROWS_SHOWN}
      depth={depth}
      renderRows={(shown) => (
        <OutlineLine
          depth={depth}
          textClassName="py-1"
          text={
            <div className={cn(KB_TEXT_CLASS, "kb-md-table")} data-query-values="true">
              <table>
                <thead>
                  <tr>
                    {columns.map((name) => (
                      <th key={name} scope="col">
                        {name}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {shown.map((record, at) => (
                    // A row has no name of its own: where it stands is what it is.
                    // oxlint-disable-next-line react/no-array-index-key -- values, not nodes: nothing in a row is kept between answers
                    <tr key={at}>
                      {columns.map((name) => (
                        <Value key={name} value={record[name]} />
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          }
        />
      )}
    />
  );
}
