/** A query as the text kb stores and shows, apart from the reading of one (`kb-dialect.ts`), which every command loads. */
import { printEdn as print, type IrQuery } from "@kb/datalog";
import { KB_DIALECT } from "./kb-dialect.ts";

export const printEdn = (ir: IrQuery): string => print(ir, KB_DIALECT);
