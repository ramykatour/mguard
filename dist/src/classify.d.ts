/**
 * The rules engine.
 *
 * Every rule here comes from the MySQL 8.0 manual, section 17.12.1 "Online DDL
 * Operations" (the support matrix), plus the ALTER TABLE notes on ALGORITHM and
 * LOCK. The behaviour of ALGORITHM/LOCK combinations was also checked against a
 * real MySQL 8.0.40 server: for example ALGORITHM=INSTANT together with
 * LOCK=NONE is rejected with error 1221, and adding a foreign key with
 * foreign_key_checks=1 is rejected for INPLACE with error 1846.
 *
 * When a fact is not known (missing table, unknown clause) the classifier
 * assumes the worst case rather than the best.
 */
import { AlterClause, AlterStatement, Op } from './parse';
import { Caps, Support, TableModel } from './types';
export interface ClassifyContext {
    caps: Caps;
    foreignKeyChecks: boolean;
    strictMode: boolean;
    table: TableModel | null;
}
export declare function classifyOp(op: Op, ctx: ClassifyContext): Support;
export interface ClauseResult {
    clause: AlterClause;
    support: Support;
}
export interface AlterClassification {
    support: Support;
    clauses: ClauseResult[];
    willFail?: {
        code: string;
        message: string;
    };
    /** Notes about the statement as a whole. */
    notes: string[];
}
export declare function classifyAlter(stmt: AlterStatement, ctx: ClassifyContext): AlterClassification;
