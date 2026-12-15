"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.renderText = renderText;
exports.renderJson = renderJson;
const estimate_1 = require("./estimate");
const ANSI = {
    reset: '\u001b[0m',
    bold: '\u001b[1m',
    dim: '\u001b[2m',
    red: '\u001b[31m',
    green: '\u001b[32m',
    yellow: '\u001b[33m',
    cyan: '\u001b[36m',
};
function painter(enabled) {
    const wrap = (code) => (text) => (enabled ? `${code}${text}${ANSI.reset}` : text);
    return {
        bold: wrap(ANSI.bold),
        dim: wrap(ANSI.dim),
        red: wrap(ANSI.red),
        green: wrap(ANSI.green),
        yellow: wrap(ANSI.yellow),
        cyan: wrap(ANSI.cyan),
    };
}
function levelLabel(level, paint) {
    if (level === 'danger')
        return paint.red(paint.bold('DANGER '));
    if (level === 'warn')
        return paint.yellow(paint.bold('WARN   '));
    return paint.green(paint.bold('OK     '));
}
function indent(text, spaces) {
    const pad = ' '.repeat(spaces);
    return text
        .split('\n')
        .map((line) => (line.length ? `${pad}${line}` : line))
        .join('\n');
}
function sqlPreview(sql, max = 160) {
    const flat = sql.replace(/\s+/g, ' ').trim();
    return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
function relative(file, cwd) {
    if (file.startsWith(cwd + '/'))
        return file.slice(cwd.length + 1);
    return file;
}
function renderText(report, options) {
    const paint = painter(options.color);
    const lines = [];
    const server = report.server
        ? `${report.server.flavor} ${report.server.version}${report.offline ? ' (assumed, offline)' : ''}`
        : 'no server';
    lines.push(paint.bold(`${report.tool.name} ${report.tool.version}`) + paint.dim(`  ·  ${server}  ·  ${report.url ?? 'offline'}`));
    lines.push(paint.dim(`read-only: SELECTs only, no DDL is ever executed  ·  ${report.files.length} file(s), ${report.summary.total} statement(s)`));
    lines.push('');
    let currentFile = null;
    for (const finding of report.statements) {
        const file = relative(finding.file, options.cwd);
        if (file !== currentFile) {
            currentFile = file;
            if (lines[lines.length - 1] !== '')
                lines.push('');
            lines.push(paint.cyan(file));
        }
        lines.push(`  ${paint.dim(`[${finding.index}]`)} line ${finding.line}  ${sqlPreview(finding.sql)}`);
        if (finding.stats && finding.table && finding.tableExists) {
            const s = finding.stats;
            const rows = `${(0, estimate_1.formatRows)(s.rows)}${s.rowsExact ? '' : ' (est.)'}`;
            lines.push(paint.dim(`      ${finding.table}  ${rows} rows  ${(0, estimate_1.formatBytes)(s.totalBytes)} (${(0, estimate_1.formatBytes)(s.dataBytes)} data, ${(0, estimate_1.formatBytes)(s.indexBytes)} index)${s.rowFormat ? `  ${s.rowFormat}` : ''}`));
        }
        else if (finding.table) {
            lines.push(paint.dim(`      ${finding.table}`));
        }
        if (!finding.skipped) {
            const flags = [
                finding.algorithm,
                finding.metadataOnly ? 'metadata only' : finding.rebuilds ? 'rewrites the table' : 'no rebuild',
                finding.blocksWrites ? 'writes blocked' : 'writes open',
            ].join('  ·  ');
            lines.push(paint.dim(`      ${flags}  ·  ${finding.duration.text}`));
        }
        lines.push(`      ${levelLabel(finding.level, paint)} ${finding.headline}`);
        lines.push(indent(finding.reason, 14));
        if (finding.willFail) {
            lines.push(indent(paint.red(`MySQL will reject this: ${finding.willFail.message}`), 14));
        }
        if (finding.dataLoss) {
            lines.push(indent(paint.red(`data loss: ${finding.dataLoss}`), 14));
        }
        for (const note of finding.notes) {
            if (!note)
                continue;
            lines.push(indent(paint.dim(`note: ${note}`), 14));
        }
        if (finding.lockHolders.length > 0) {
            lines.push(indent(paint.red('open transactions in the way:'), 14));
            for (const trx of finding.lockHolders.slice(0, 5)) {
                const who = [trx.user, trx.host].filter(Boolean).join('@');
                const query = trx.query ?? trx.threadState ?? '';
                lines.push(indent(paint.red(`thread ${trx.threadId ?? '?'} ${who} · ${(0, estimate_1.formatDuration)(trx.ageSeconds)} old · ${trx.rowsLocked ?? 0} rows locked · ${trx.state}${query ? ` · ${sqlPreview(query, 80)}` : ''}`), 16));
            }
            lines.push(indent(paint.dim('the ALTER queues behind it, and every new query on the table queues behind the ALTER'), 16));
        }
        if (finding.rewrite.safeSql) {
            lines.push(indent(paint.green('run instead:'), 14));
            lines.push(indent(paint.green(finding.rewrite.safeSql), 16));
        }
        if (finding.rewrite.staged) {
            lines.push(indent(paint.green('or stage it:'), 14));
            lines.push(indent(paint.green(finding.rewrite.staged), 16));
        }
        if (finding.rewrite.ptOsc) {
            lines.push(indent(paint.dim('or with an online schema change tool:'), 14));
            lines.push(indent(paint.green(finding.rewrite.ptOsc), 16));
            if (finding.rewrite.ghOst)
                lines.push(indent(paint.green(finding.rewrite.ghOst), 16));
        }
    }
    lines.push('');
    for (const warning of report.warnings) {
        lines.push(paint.yellow(`note: ${warning}`));
    }
    if (report.warnings.length)
        lines.push('');
    const { ok, warn, danger, skipped, total } = report.summary;
    const parts = [
        paint.green(`${ok} ok`),
        warn ? paint.yellow(`${warn} warning${warn === 1 ? '' : 's'}`) : paint.dim('0 warnings'),
        danger ? paint.red(`${danger} dangerous`) : paint.dim('0 dangerous'),
    ];
    if (skipped)
        parts.push(paint.dim(`${skipped} skipped`));
    lines.push(`${total} statement${total === 1 ? '' : 's'}: ${parts.join('  ·  ')}`);
    lines.push(danger > 0 ? paint.red(`exit ${report.exitCode} — this migration set is not safe to run as written`) : paint.dim(`exit ${report.exitCode}`));
    return `${lines.join('\n')}\n`;
}
function renderJson(report) {
    return `${JSON.stringify(report, null, 2)}\n`;
}
