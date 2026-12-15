import { TableRef } from './parse';
import { ParsedStatement } from './statements';
import { Support, TableModel } from './types';
import { Target } from './inspect';
export interface Rewrite {
    /** The same change with the ALGORITHM/LOCK clause that is valid for it. */
    safeSql: string | null;
    /** pt-online-schema-change command for a table rewrite. */
    ptOsc: string | null;
    /** gh-ost command for a table rewrite. */
    ghOst: string | null;
    /** A staged plan when no single statement is safe (type changes). */
    staged: string | null;
    notes: string[];
}
export interface RewriteInput {
    stmt: ParsedStatement;
    support: Support;
    tableRef: TableRef | null;
    table: TableModel | null;
    target: Target;
    /** True when the table is big enough that an online tool is worth the setup. */
    big: boolean;
    /** @@foreign_key_checks on the target server. */
    foreignKeyChecks: boolean;
}
export declare function buildRewrite(input: RewriteInput): Rewrite;
