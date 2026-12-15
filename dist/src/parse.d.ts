/**
 * A small, purpose-built SQL reader.
 *
 * It does not try to be a full MySQL grammar. It understands exactly what a
 * migration file contains: statements, ALTER TABLE clause lists, column
 * definitions and index definitions, well enough to tell an INSTANT metadata
 * change from a table copy. Anything it does not recognise is reported as
 * "unknown", never guessed as safe.
 */
export type TokenType = 'word' | 'ident' | 'string' | 'number' | 'punct';
export interface Token {
    type: TokenType;
    /** Raw source text, backticks/quotes included. */
    text: string;
    /** Unquoted value: identifier name, unescaped string, or the word itself. */
    value: string;
    /** Uppercase of value, for keyword comparison. */
    upper: string;
    start: number;
    end: number;
    line: number;
}
export declare function tokenize(sql: string): Token[];
export interface Statement {
    text: string;
    tokens: Token[];
    line: number;
    /** The whole file, so a clause can be sliced back out with its original spacing. */
    source: string;
}
/** Split a migration file into statements on top-level semicolons. */
export declare function splitStatements(sql: string): Statement[];
export interface TableRef {
    schema?: string;
    name: string;
    raw: string;
}
export declare function parseTableRef(tokens: Token[], i: number): {
    ref: TableRef;
    next: number;
} | null;
export interface ColumnDef {
    name: string;
    /** Normalised type family, e.g. "int", "varchar", "enum". */
    baseType: string;
    /** Type as written, e.g. "VARCHAR(255)". */
    typeText: string;
    args: string[];
    unsigned: boolean;
    /** undefined when the statement does not say. */
    nullable?: boolean;
    hasDefault: boolean;
    defaultValue?: string;
    autoIncrement: boolean;
    generated?: {
        stored: boolean;
        expr: string;
    };
    unique: boolean;
    primaryKey: boolean;
    charset?: string;
    position?: {
        kind: 'first';
    } | {
        kind: 'after';
        column: string;
    };
    raw: string;
}
export declare function isStringType(baseType: string): boolean;
/** Parse a column definition starting at the column name. */
export declare function parseColumnDef(tokens: Token[], i: number): {
    def: ColumnDef;
    next: number;
} | null;
export interface IndexSpec {
    name?: string;
    kind: 'index' | 'primary' | 'unique' | 'fulltext' | 'spatial';
    columns: string[];
    using?: string;
}
export type Op = {
    kind: 'add_column';
    column: ColumnDef;
} | {
    kind: 'drop_column';
    column: string;
} | {
    kind: 'modify_column';
    column: ColumnDef;
} | {
    kind: 'change_column';
    from: string;
    column: ColumnDef;
} | {
    kind: 'rename_column';
    from: string;
    to: string;
} | {
    kind: 'alter_default';
    column: string;
    action: 'set' | 'drop';
    value?: string;
} | {
    kind: 'add_index';
    index: IndexSpec;
} | {
    kind: 'drop_index';
    name: string;
    primary?: boolean;
} | {
    kind: 'rename_index';
    from: string;
    to: string;
} | {
    kind: 'add_foreign_key';
    name?: string;
    columns: string[];
    refTable: string;
} | {
    kind: 'drop_foreign_key';
    name: string;
} | {
    kind: 'add_check';
    name?: string;
} | {
    kind: 'drop_check';
    name: string;
} | {
    kind: 'rename_table';
    to: TableRef;
} | {
    kind: 'auto_increment';
    value: string;
} | {
    kind: 'row_format';
    value: string;
} | {
    kind: 'key_block_size';
    value: string;
} | {
    kind: 'engine';
    value: string;
} | {
    kind: 'force';
} | {
    kind: 'convert_charset';
    charset: string;
} | {
    kind: 'charset';
    charset: string;
} | {
    kind: 'order_by';
} | {
    kind: 'partition';
    action: string;
} | {
    kind: 'tablespace';
    action: string;
} | {
    kind: 'index_visibility';
    index: string;
    visible: boolean;
} | {
    kind: 'stats';
} | {
    kind: 'algorithm';
    value: string;
} | {
    kind: 'lock';
    value: string;
} | {
    kind: 'unknown';
    text: string;
};
export interface AlterClause {
    raw: string;
    op: Op;
}
export interface AlterStatement {
    type: 'alter_table';
    raw: string;
    line: number;
    table: TableRef;
    clauses: AlterClause[];
    algorithm?: string;
    lock?: string;
}
export declare function splitTopLevel(tokens: Token[], sep: string): Token[][];
export declare function isKeyword(t: Token | undefined, word: string): boolean;
export declare function parseAlterTable(tokens: Token[], raw: string, line: number, source?: string): AlterStatement | null;
