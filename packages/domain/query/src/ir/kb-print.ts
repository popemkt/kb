/** A query as the text kb stores and shows, apart from the reading of one (`kb-dialect.ts`), which every command loads. */
import type { IrQuery } from "./ir.ts";
import { KB_DIALECT } from "./kb-dialect.ts";
import { printEdn as print } from "./print.ts";

export const printEdn = (ir: IrQuery): string => print(ir, KB_DIALECT);
