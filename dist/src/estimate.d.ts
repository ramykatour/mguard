import { Support, TableModel } from './types';
export interface DurationEstimate {
    seconds: number | null;
    /** Human sentence, always honest about being an estimate. */
    text: string;
}
/**
 * Very rough wall-clock estimate. A table copy is bytes of data plus indexes
 * divided by a throughput figure the user can override. It is an order of
 * magnitude, not a promise, and the report always says so.
 */
export declare function estimateDuration(support: Support, table: TableModel | null, throughputMbS?: number): DurationEstimate;
export declare function formatDuration(seconds: number): string;
export declare function formatBytes(bytes: number): string;
export declare function formatRows(rows: number): string;
export declare const DEFAULT_THROUGHPUT = 40;
