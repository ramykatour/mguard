import { AlterStatement, IndexSpec, Statement, TableRef } from './parse';
export interface CreateIndexStatement {
    type: 'create_index';
    raw: string;
    line: number;
    table: TableRef;
    index: IndexSpec;
}
export interface DropIndexStatement {
    type: 'drop_index';
    raw: string;
    line: number;
    table: TableRef;
    name: string;
}
export interface RenameTableStatement {
    type: 'rename_table';
    raw: string;
    line: number;
    pairs: {
        from: TableRef;
        to: TableRef;
    }[];
}
export interface CreateTableStatement {
    type: 'create_table';
    raw: string;
    line: number;
    table: TableRef;
    ifNotExists: boolean;
}
export interface DropTableStatement {
    type: 'drop_table';
    raw: string;
    line: number;
    tables: TableRef[];
}
export interface TruncateStatement {
    type: 'truncate';
    raw: string;
    line: number;
    table: TableRef;
}
export interface OptimizeStatement {
    type: 'optimize';
    raw: string;
    line: number;
    tables: TableRef[];
}
export interface OtherStatement {
    type: 'other';
    raw: string;
    line: number;
    keyword: string;
    /** Statements mguard deliberately does not analyse (DML, SET, USE, stored programs). */
    ignored: boolean;
}
export type ParsedStatement = AlterStatement | CreateIndexStatement | DropIndexStatement | RenameTableStatement | CreateTableStatement | DropTableStatement | TruncateStatement | OptimizeStatement | OtherStatement;
export declare function parseStatement(stmt: Statement): ParsedStatement;
export declare function statementTables(stmt: ParsedStatement): TableRef[];
