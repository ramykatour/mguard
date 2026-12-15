/** Core types shared by the parser, classifier and reporters. */
export type Algorithm = 'INSTANT' | 'INPLACE' | 'COPY';
export type Level = 'ok' | 'warn' | 'danger';
export interface VersionNumber {
    major: number;
    minor: number;
    patch: number;
}
export type Flavor = 'mysql' | 'mariadb' | 'percona';
/** What the connected server can actually do, derived from SELECT VERSION(). */
export interface Caps {
    version: VersionNumber;
    raw: string;
    flavor: Flavor;
    /** ALGORITHM=INSTANT exists at all (MySQL 8.0.12+). */
    instant: boolean;
    /** INSTANT ADD COLUMN works in any position (8.0.29+); before that only as the last column. */
    instantAddAnywhere: boolean;
    /** INSTANT DROP COLUMN (8.0.29+). */
    instantDropColumn: boolean;
    /** INSTANT RENAME COLUMN / CHANGE with same type (8.0.28+). */
    instantRenameColumn: boolean;
    /** INSTANT table rename (8.0+). */
    instantRenameTable: boolean;
    /** Maximum number of instant row versions before a rebuild is required. */
    instantMaxRowVersions: number;
}
export interface ColumnModel {
    name: string;
    ordinal: number;
    /** information_schema.COLUMNS.DATA_TYPE, lower case, e.g. "varchar". */
    baseType: string;
    /** COLUMN_TYPE as written by the server, e.g. "varchar(255)" or "int unsigned". */
    typeText: string;
    maxChars: number | null;
    charset: string | null;
    nullable: boolean;
    hasDefault: boolean;
    defaultText: string | null;
    autoIncrement: boolean;
    generatedStored: boolean;
}
export interface IndexModel {
    name: string;
    kind: 'primary' | 'unique' | 'index' | 'fulltext' | 'spatial';
    columns: string[];
}
export interface TableModel {
    schema: string;
    name: string;
    exists: boolean;
    engine: string | null;
    rowEstimate: number;
    dataLength: number;
    indexLength: number;
    dataFree: number;
    rowFormat: string | null;
    collation: string | null;
    createOptions: string | null;
    columns: ColumnModel[];
    indexes: IndexModel[];
    hasFulltext: boolean;
    totalRowVersions: number | null;
    /** charset name -> maximum bytes per character. */
    charsetMaxLen: Record<string, number>;
}
export interface OpenTransaction {
    trxId: string;
    state: string;
    startedAt: string;
    ageSeconds: number;
    threadId: number | null;
    rowsLocked: number | null;
    rowsModified: number | null;
    query: string | null;
    user: string | null;
    host: string | null;
    db: string | null;
    command: string | null;
    threadTime: number | null;
    threadState: string | null;
    /** Table the transaction holds a lock on, when known. */
    lockedTable?: string;
}
export interface TableLockState {
    schema: string;
    table: string;
    /** Transactions holding row locks on this table. */
    lockHolders: OpenTransaction[];
    /** Sessions waiting for a metadata lock on this table. */
    pendingMdlWaiters: number;
}
export interface ServerContext {
    caps: Caps;
    foreignKeyChecks: boolean;
    strictMode: boolean;
    host: string;
    port: number;
    user: string;
    database: string | null;
}
/** Result of classifying one ALTER clause (or one standalone DDL statement). */
export interface Support {
    algorithm: Algorithm;
    /** Table data is rewritten. */
    rebuilds: boolean;
    /** Writes (INSERT/UPDATE/DELETE) are blocked for the duration. */
    blocksWrites: boolean;
    /** Reads are blocked too (rare, e.g. DISCARD TABLESPACE). */
    blocksReads: boolean;
    /** Only the data dictionary changes. */
    metadataOnly: boolean;
    /** The statement reads the whole table (an index build) without rewriting it. */
    scansTable: boolean;
    /** The ALGORITHM/LOCK pair that is valid for this operation on this server, if any. */
    suggestedClause: string | null;
    reason: string;
    /** Irreversible data loss, described. */
    dataLoss?: string;
    notes: string[];
    /** Set when the statement as written cannot run on this server. */
    willFail?: {
        code: string;
        message: string;
    };
}
