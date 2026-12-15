import { ParsedStatement } from '../src/statements';
import { ClassifyContext } from '../src/classify';
import { ColumnModel, TableModel } from '../src/types';
export declare function parse(sql: string): ParsedStatement;
export declare function column(partial: Partial<ColumnModel> & {
    name: string;
}): ColumnModel;
export declare function table(columns: ColumnModel[], extra?: Partial<TableModel>): TableModel;
export declare function ctx(version: string, live: TableModel | null, foreignKeyChecks?: boolean): ClassifyContext;
