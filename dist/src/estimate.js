"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEFAULT_THROUGHPUT = void 0;
exports.estimateDuration = estimateDuration;
exports.formatDuration = formatDuration;
exports.formatBytes = formatBytes;
exports.formatRows = formatRows;
const DEFAULT_THROUGHPUT_MB_S = 40;
/**
 * Very rough wall-clock estimate. A table copy is bytes of data plus indexes
 * divided by a throughput figure the user can override. It is an order of
 * magnitude, not a promise, and the report always says so.
 */
function estimateDuration(support, table, throughputMbS = DEFAULT_THROUGHPUT_MB_S) {
    if (!table || !table.exists) {
        return { seconds: null, text: 'unknown (table not found)' };
    }
    if (support.metadataOnly) {
        return { seconds: 0.1, text: 'under a second (metadata only)' };
    }
    const bytes = support.rebuilds
        ? table.dataLength + table.indexLength
        : Math.max(table.dataLength, 1);
    const mb = bytes / (1024 * 1024);
    if (support.rebuilds && table.rowEstimate === 0 && mb < 1) {
        return { seconds: 0.5, text: 'under a second (table is empty)' };
    }
    // A copy writes undo and redo for every row, so it runs at roughly half the
    // speed of an in-place rebuild.
    const rate = support.algorithm === 'COPY' ? throughputMbS / 2 : throughputMbS;
    const seconds = Math.max(0.5, mb / rate);
    return {
        seconds,
        text: `~${formatDuration(seconds)} to ${support.algorithm === 'COPY' ? 'copy' : support.rebuilds ? 'rebuild' : 'scan'} ~${formatBytes(bytes)} at ${rate} MB/s (estimate; run a real one on a replica first)`,
    };
}
function formatDuration(seconds) {
    if (seconds < 1)
        return `${seconds.toFixed(1)}s`;
    if (seconds < 90)
        return `${Math.round(seconds)}s`;
    if (seconds < 3600)
        return `${Math.round(seconds / 60)} min`;
    return `${(seconds / 3600).toFixed(1)} h`;
}
function formatBytes(bytes) {
    if (bytes < 1024)
        return `${bytes} B`;
    if (bytes < 1024 * 1024)
        return `${(bytes / 1024).toFixed(0)} KB`;
    if (bytes < 1024 * 1024 * 1024)
        return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}
function formatRows(rows) {
    if (rows < 1000)
        return `${rows}`;
    if (rows < 1_000_000)
        return `${(rows / 1000).toFixed(1)}K`;
    if (rows < 1_000_000_000)
        return `${(rows / 1_000_000).toFixed(1)}M`;
    return `${(rows / 1_000_000_000).toFixed(1)}B`;
}
exports.DEFAULT_THROUGHPUT = DEFAULT_THROUGHPUT_MB_S;
