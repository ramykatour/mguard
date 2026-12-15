/**
 * Everything that touches the database lives here.
 *
 * mguard is read-only by construction: the only statements it ever sends are
 * SELECTs against information_schema / performance_schema, plus two session
 * SETs (read-only transaction mode and a short lock_wait_timeout) so a stuck
 * metadata lock cannot hang the check itself.
 */
import mysql from 'mysql2/promise';
import { OpenTransaction, ServerContext, TableLockState, TableModel } from './types';
export interface Target {
    url: string;
    host: string;
    port: number;
    user: string;
    database: string | null;
    ssl: boolean;
}
export declare function parseTarget(url: string): Target;
/** Hide the password so it can be printed and pasted into an issue. */
export declare function redactUrl(url: string): string;
export interface Connection {
    conn: mysql.Connection;
    target: Target;
    server: ServerContext;
    close(): Promise<void>;
}
export declare function connect(url: string): Promise<Connection>;
export declare function readCharsetMaxLen(conn: mysql.Connection): Promise<Record<string, number>>;
export interface TableKey {
    schema: string;
    name: string;
}
export declare function tableKey(schema: string, name: string): string;
export declare function readTables(conn: mysql.Connection, keys: TableKey[], charsetMaxLen: Record<string, number>): Promise<Map<string, TableModel>>;
export declare function readOpenTransactions(conn: mysql.Connection, minSeconds: number): Promise<OpenTransaction[]>;
export declare function readTableLocks(conn: mysql.Connection, keys: TableKey[], transactions: OpenTransaction[]): Promise<Map<string, TableLockState>>;
export declare function countRows(conn: mysql.Connection, schema: string, table: string): Promise<number | null>;
/** Whether this account can see other sessions' transactions (needs PROCESS). */
export declare function hasProcessPrivilege(conn: mysql.Connection): Promise<boolean>;
