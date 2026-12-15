import { Level, OpenTransaction } from './types';
import { Rewrite } from './rewrite';
import { DurationEstimate, formatBytes, formatDuration, formatRows } from './estimate';
export interface Options {
    paths: string[];
    url?: string;
    longTxnSeconds: number;
    throughputMbS: number;
    bigTableRows: number;
    bigTableMb: number;
    exactRows: boolean;
    offline: boolean;
    serverVersion: string;
    failOn: 'danger' | 'warn' | 'never';
}
export declare const DEFAULT_OPTIONS: Omit<Options, 'paths'>;
export interface Finding {
    file: string;
    line: number;
    index: number;
    sql: string;
    kind: string;
    table: string | null;
    tableExists: boolean;
    stats: {
        rows: number;
        rowsExact: boolean;
        dataBytes: number;
        indexBytes: number;
        totalBytes: number;
        rowFormat: string | null;
    } | null;
    algorithm: string;
    rebuilds: boolean;
    blocksWrites: boolean;
    blocksReads: boolean;
    metadataOnly: boolean;
    scansTable: boolean;
    level: Level;
    headline: string;
    reason: string;
    notes: string[];
    dataLoss?: string;
    willFail?: {
        code: string;
        message: string;
    };
    duration: DurationEstimate;
    lockHolders: OpenTransaction[];
    pendingMdlWaiters: number;
    rewrite: Rewrite;
    skipped: boolean;
}
export interface Report {
    tool: {
        name: string;
        version: string;
    };
    startedAt: string;
    url: string | null;
    offline: boolean;
    server: {
        version: string;
        flavor: string;
        foreignKeyChecks: boolean;
        strictMode: boolean;
    } | null;
    files: string[];
    statements: Finding[];
    summary: {
        total: number;
        ok: number;
        warn: number;
        danger: number;
        skipped: number;
    };
    warnings: string[];
    exitCode: number;
}
export declare function collectFiles(inputs: string[]): string[];
export declare function runCheck(options: Options, version: string): Promise<Report>;
export { formatBytes, formatRows, formatDuration };
