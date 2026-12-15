"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.formatDuration = exports.formatRows = exports.formatBytes = exports.DEFAULT_OPTIONS = void 0;
exports.collectFiles = collectFiles;
exports.runCheck = runCheck;
const node_fs_1 = __importDefault(require("node:fs"));
const node_path_1 = __importDefault(require("node:path"));
const parse_1 = require("./parse");
const statements_1 = require("./statements");
const classify_1 = require("./classify");
const version_1 = require("./version");
const rewrite_1 = require("./rewrite");
const estimate_1 = require("./estimate");
Object.defineProperty(exports, "formatBytes", { enumerable: true, get: function () { return estimate_1.formatBytes; } });
Object.defineProperty(exports, "formatDuration", { enumerable: true, get: function () { return estimate_1.formatDuration; } });
Object.defineProperty(exports, "formatRows", { enumerable: true, get: function () { return estimate_1.formatRows; } });
const inspect_1 = require("./inspect");
exports.DEFAULT_OPTIONS = {
    longTxnSeconds: 60,
    throughputMbS: 40,
    bigTableRows: 100_000,
    bigTableMb: 1024,
    exactRows: false,
    offline: false,
    serverVersion: '8.0.36',
    failOn: 'danger',
};
/* ------------------------------------------------------------------ */
/* File discovery                                                       */
/* ------------------------------------------------------------------ */
function collectFiles(inputs) {
    const out = [];
    const walk = (p) => {
        const stat = node_fs_1.default.statSync(p);
        if (stat.isDirectory()) {
            for (const entry of node_fs_1.default.readdirSync(p).sort()) {
                if (entry.startsWith('.') || entry === 'node_modules')
                    continue;
                walk(node_path_1.default.join(p, entry));
            }
            return;
        }
        if (/\.sql$/i.test(p))
            out.push(p);
    };
    for (const input of inputs) {
        const resolved = node_path_1.default.resolve(input);
        if (!node_fs_1.default.existsSync(resolved))
            throw new Error(`No such file or directory: ${input}`);
        walk(resolved);
    }
    return out;
}
/* ------------------------------------------------------------------ */
/* Schema projection                                                    */
/* ------------------------------------------------------------------ */
/**
 * Keeps an in-memory model of each table so a later statement in the same run
 * sees what an earlier one did ("ADD COLUMN a" then "MODIFY a BIGINT").
 */
class Projection {
    defaultSchema;
    tables = new Map();
    constructor(defaultSchema) {
        this.defaultSchema = defaultSchema;
    }
    key(ref) {
        const schema = ref.schema ?? this.defaultSchema ?? '';
        return { schema, name: ref.name };
    }
    get(ref) {
        const k = this.key(ref);
        return this.tables.get((0, inspect_1.tableKey)(k.schema, k.name)) ?? null;
    }
    set(k, model) {
        this.tables.set((0, inspect_1.tableKey)(k.schema, k.name), model);
    }
    all() {
        return [...this.tables.values()];
    }
    apply(stmt) {
        if (stmt.type === 'alter_table') {
            const model = this.get(stmt.table);
            if (!model)
                return;
            for (const clause of stmt.clauses) {
                const op = clause.op;
                if (op.kind === 'add_column') {
                    const col = {
                        name: op.column.name,
                        ordinal: model.columns.length + 1,
                        baseType: op.column.baseType,
                        typeText: op.column.typeText,
                        maxChars: op.column.args.length ? Number.parseInt(op.column.args[0], 10) || null : null,
                        charset: op.column.charset ?? null,
                        nullable: op.column.nullable !== false,
                        hasDefault: op.column.hasDefault,
                        defaultText: op.column.defaultValue ?? null,
                        autoIncrement: op.column.autoIncrement,
                        generatedStored: op.column.generated?.stored ?? false,
                    };
                    model.columns.push(col);
                }
                else if (op.kind === 'drop_column') {
                    model.columns = model.columns.filter((c) => c.name.toLowerCase() !== op.column.toLowerCase());
                }
                else if (op.kind === 'modify_column') {
                    const existing = model.columns.find((c) => c.name.toLowerCase() === op.column.name.toLowerCase());
                    if (existing) {
                        existing.baseType = op.column.baseType;
                        existing.typeText = op.column.typeText;
                    }
                }
                else if (op.kind === 'change_column') {
                    const existing = model.columns.find((c) => c.name.toLowerCase() === op.from.toLowerCase());
                    if (existing) {
                        existing.name = op.column.name;
                        existing.baseType = op.column.baseType;
                        existing.typeText = op.column.typeText;
                    }
                }
                else if (op.kind === 'rename_column') {
                    const existing = model.columns.find((c) => c.name.toLowerCase() === op.from.toLowerCase());
                    if (existing)
                        existing.name = op.to;
                }
                else if (op.kind === 'add_index') {
                    model.indexes.push({
                        name: op.index.name ?? `idx_${model.indexes.length + 1}`,
                        kind: op.index.kind,
                        columns: op.index.columns,
                    });
                    if (op.index.kind === 'fulltext')
                        model.hasFulltext = true;
                }
                else if (op.kind === 'drop_index' && !op.primary) {
                    model.indexes = model.indexes.filter((i) => i.name.toLowerCase() !== op.name.toLowerCase());
                }
            }
        }
        else if (stmt.type === 'create_index') {
            const model = this.get(stmt.table);
            if (model) {
                model.indexes.push({ name: stmt.index.name ?? 'idx', kind: stmt.index.kind, columns: stmt.index.columns });
                if (stmt.index.kind === 'fulltext')
                    model.hasFulltext = true;
            }
        }
        else if (stmt.type === 'drop_index') {
            const model = this.get(stmt.table);
            if (model)
                model.indexes = model.indexes.filter((i) => i.name.toLowerCase() !== stmt.name.toLowerCase());
        }
        else if (stmt.type === 'create_table') {
            const k = this.key(stmt.table);
            this.set(k, {
                schema: k.schema,
                name: k.name,
                exists: true,
                engine: 'InnoDB',
                rowEstimate: 0,
                dataLength: 0,
                indexLength: 0,
                dataFree: 0,
                rowFormat: null,
                collation: null,
                createOptions: null,
                columns: [],
                indexes: [],
                hasFulltext: false,
                totalRowVersions: 0,
                charsetMaxLen: {},
            });
        }
        else if (stmt.type === 'rename_table') {
            for (const pair of stmt.pairs) {
                const model = this.get(pair.from);
                if (!model)
                    continue;
                const to = this.key(pair.to);
                model.schema = to.schema;
                model.name = to.name;
                this.set(to, model);
            }
        }
    }
}
function safeSupport(reason) {
    return {
        algorithm: 'INSTANT',
        rebuilds: false,
        blocksWrites: false,
        blocksReads: false,
        metadataOnly: true,
        scansTable: false,
        suggestedClause: null,
        reason,
        notes: [],
    };
}
function classifyStatement(stmt, ctx) {
    switch (stmt.type) {
        case 'alter_table': {
            const c = (0, classify_1.classifyAlter)(stmt, ctx);
            return { support: c.support, willFail: c.willFail, notes: c.notes, kind: 'ALTER TABLE' };
        }
        case 'create_index': {
            const s = (0, classify_1.classifyOp)({ kind: 'add_index', index: stmt.index }, ctx);
            return { support: s, notes: s.notes, kind: 'CREATE INDEX' };
        }
        case 'drop_index': {
            const s = (0, classify_1.classifyOp)({ kind: 'drop_index', name: stmt.name, primary: stmt.name.toUpperCase() === 'PRIMARY' }, ctx);
            return { support: s, notes: s.notes, kind: 'DROP INDEX' };
        }
        case 'rename_table': {
            const s = (0, classify_1.classifyOp)({ kind: 'rename_table', to: stmt.pairs[0].to }, ctx);
            return { support: s, notes: s.notes, kind: 'RENAME TABLE' };
        }
        case 'create_table':
            return { support: safeSupport('creating a new table touches no existing data'), notes: [], kind: 'CREATE TABLE' };
        case 'drop_table': {
            const s = (0, classify_1.classifyOp)({ kind: 'unknown', text: 'DROP TABLE' }, ctx);
            return {
                support: {
                    ...s,
                    algorithm: 'COPY',
                    rebuilds: false,
                    blocksWrites: true,
                    metadataOnly: false,
                    suggestedClause: null,
                    reason: 'DROP TABLE deletes the table and every row in it. There is no safe rewrite and no undo.',
                    dataLoss: 'the whole table and its rows are deleted',
                },
                notes: ['Take a backup or a clone first: CREATE TABLE backup LIKE t; INSERT INTO backup SELECT * FROM t;'],
                kind: 'DROP TABLE',
            };
        }
        case 'truncate': {
            const s = (0, classify_1.classifyOp)({ kind: 'unknown', text: 'TRUNCATE' }, ctx);
            return {
                support: {
                    ...s,
                    algorithm: 'INPLACE',
                    rebuilds: false,
                    blocksWrites: true,
                    metadataOnly: false,
                    suggestedClause: null,
                    reason: 'TRUNCATE is fast, but it takes an exclusive metadata lock, so reads and writes wait until it finishes, and every row is gone.',
                    dataLoss: 'every row in the table is deleted',
                },
                notes: [],
                kind: 'TRUNCATE',
            };
        }
        case 'optimize': {
            const s = (0, classify_1.classifyOp)({ kind: 'force' }, ctx);
            return {
                support: { ...s, suggestedClause: null, reason: 'OPTIMIZE TABLE rebuilds the table (it is ALTER TABLE ... FORCE under the hood) and accepts no ALGORITHM or LOCK clause.' },
                notes: [],
                kind: 'OPTIMIZE TABLE',
            };
        }
        default:
            return { support: safeSupport('not a DDL statement'), notes: [], kind: stmt.type };
    }
}
function judge(support, willFail, table, lockHolders, pendingMdlWaiters, duration, opts) {
    if (willFail) {
        return { level: 'danger', headline: `will fail with error ${willFail.code}` };
    }
    if (support.dataLoss) {
        return { level: 'danger', headline: `destroys data: ${support.dataLoss}` };
    }
    if (lockHolders.length > 0) {
        const worst = lockHolders[0];
        return {
            level: 'danger',
            headline: `will wait behind ${lockHolders.length} open transaction${lockHolders.length === 1 ? '' : 's'} (oldest ${(0, estimate_1.formatDuration)(worst.ageSeconds)}) and block every query on the table while it waits`,
        };
    }
    if (support.blocksReads) {
        return { level: 'danger', headline: 'takes the table offline: reads and writes both stop' };
    }
    const rows = table?.rowEstimate ?? 0;
    const bytes = (table?.dataLength ?? 0) + (table?.indexLength ?? 0);
    const big = rows >= opts.bigTableRows || bytes >= opts.bigTableMb * 1024 * 1024;
    const small = rows < 10_000 && bytes < 10 * 1024 * 1024;
    if (support.blocksWrites && rows > 0 && small) {
        return {
            level: 'warn',
            headline: `blocks writes, but the table only holds ${(0, estimate_1.formatRows)(rows)} rows (${(0, estimate_1.formatBytes)(bytes)}): ~${(0, estimate_1.formatDuration)(duration.seconds ?? 0)}`,
        };
    }
    if (support.blocksWrites && rows > 0) {
        return {
            level: 'danger',
            headline: `writes are blocked for ~${(0, estimate_1.formatDuration)(duration.seconds ?? 0)} on ${(0, estimate_1.formatRows)(rows)} rows`,
        };
    }
    if (support.blocksWrites && rows === 0) {
        return { level: 'warn', headline: 'writes would be blocked, but the table is empty so this is fast now' };
    }
    if (support.rebuilds && big) {
        return {
            level: 'danger',
            headline: `rewrites ${(0, estimate_1.formatBytes)(bytes)} (${(0, estimate_1.formatRows)(rows)} rows) with writes still open: ~${(0, estimate_1.formatDuration)(duration.seconds ?? 0)}, plus IO and replica lag`,
        };
    }
    if (support.rebuilds) {
        return {
            level: 'warn',
            headline: rows === 0
                ? 'rewrites the table, but it is empty'
                : `rewrites ${(0, estimate_1.formatBytes)(bytes)} with writes still open: ~${(0, estimate_1.formatDuration)(duration.seconds ?? 0)}`,
        };
    }
    if (support.scansTable && big) {
        return {
            level: 'warn',
            headline: `reads all ${(0, estimate_1.formatBytes)(bytes)} (${(0, estimate_1.formatRows)(rows)} rows) to build the index: ~${(0, estimate_1.formatDuration)(duration.seconds ?? 0)}, writes stay open but IO and replica lag follow`,
        };
    }
    if (pendingMdlWaiters > 0) {
        return { level: 'warn', headline: `${pendingMdlWaiters} session(s) are already waiting for a metadata lock on this table` };
    }
    if (support.metadataOnly) {
        return { level: 'ok', headline: 'metadata only: no row is read or written' };
    }
    return { level: 'ok', headline: 'online: writes continue' };
}
/* ------------------------------------------------------------------ */
/* The run                                                              */
/* ------------------------------------------------------------------ */
async function runCheck(options, version) {
    const files = collectFiles(options.paths);
    const warnings = [];
    const statements = [];
    let connection = null;
    const offline = options.offline || !options.url;
    if (files.length === 0) {
        throw new Error('No .sql files found in the paths you gave me.');
    }
    // Parse everything first so we know which tables the run touches.
    const parsedFiles = [];
    for (const file of files) {
        const sql = node_fs_1.default.readFileSync(file, 'utf8');
        const stmts = (0, parse_1.splitStatements)(sql).map(statements_1.parseStatement);
        parsedFiles.push({ file, statements: stmts });
    }
    const defaultSchema = options.url ? (() => {
        try {
            const u = new URL(options.url);
            return u.pathname && u.pathname !== '/' ? decodeURIComponent(u.pathname.slice(1)) : null;
        }
        catch {
            return null;
        }
    })() : null;
    const projection = new Projection(defaultSchema);
    let caps = (0, version_1.parseVersion)(options.serverVersion);
    let foreignKeyChecks = true;
    let strictMode = true;
    let transactions = [];
    let lockMap = new Map();
    if (!offline && options.url) {
        connection = await (0, inspect_1.connect)(options.url);
        caps = connection.server.caps;
        foreignKeyChecks = connection.server.foreignKeyChecks;
        strictMode = connection.server.strictMode;
        if (caps.flavor === 'mariadb') {
            warnings.push('This is MariaDB. Its online DDL rules differ from MySQL in places, so treat the verdicts as advisory.');
        }
        // Every table the run mentions, with the schema defaulted from the URL.
        const keys = [];
        for (const { statements: stmts } of parsedFiles) {
            for (const stmt of stmts) {
                for (const ref of (0, statements_1.statementTables)(stmt)) {
                    const schema = ref.schema ?? defaultSchema;
                    if (!schema) {
                        warnings.push(`Table "${ref.name}" has no schema and the URL has no database, so mguard cannot read its size.`);
                        continue;
                    }
                    const key = { schema, name: ref.name };
                    if (!keys.some((k) => k.schema === key.schema && k.name === key.name))
                        keys.push(key);
                }
            }
        }
        const charsetMaxLen = await (0, inspect_1.readCharsetMaxLen)(connection.conn);
        const tables = await (0, inspect_1.readTables)(connection.conn, keys, charsetMaxLen);
        for (const key of keys) {
            const existing = tables.get((0, inspect_1.tableKey)(key.schema, key.name));
            if (existing) {
                projection.set(key, existing);
            }
            else {
                projection.set(key, {
                    schema: key.schema,
                    name: key.name,
                    exists: false,
                    engine: null,
                    rowEstimate: 0,
                    dataLength: 0,
                    indexLength: 0,
                    dataFree: 0,
                    rowFormat: null,
                    collation: null,
                    createOptions: null,
                    columns: [],
                    indexes: [],
                    hasFulltext: false,
                    totalRowVersions: null,
                    charsetMaxLen,
                });
            }
        }
        if (options.exactRows) {
            for (const model of projection.all()) {
                if (!model.exists || model.engine === null)
                    continue;
                const exact = await (0, inspect_1.countRows)(connection.conn, model.schema, model.name);
                if (exact !== null)
                    model.rowEstimate = exact;
            }
        }
        try {
            transactions = await (0, inspect_1.readOpenTransactions)(connection.conn, options.longTxnSeconds);
            lockMap = await (0, inspect_1.readTableLocks)(connection.conn, keys, transactions);
        }
        catch (error) {
            warnings.push(`Could not read open transactions or locks (${error.message}). The blocking check needs the PROCESS privilege.`);
        }
        if (!(await (0, inspect_1.hasProcessPrivilege)(connection.conn))) {
            warnings.push('This account has no PROCESS privilege, so MySQL only shows it its own transactions: the open-transaction check can miss blockers.');
        }
    }
    else {
        warnings.push(`Offline mode: no connection, so table sizes and open transactions are unknown and the rules assume MySQL ${options.serverVersion}.`);
    }
    let index = 0;
    try {
        for (const { file, statements: stmts } of parsedFiles) {
            for (const stmt of stmts) {
                if (stmt.type === 'other') {
                    if (!stmt.ignored) {
                        index += 1;
                        statements.push({
                            file,
                            line: stmt.line,
                            index,
                            sql: stmt.raw,
                            kind: stmt.keyword,
                            table: null,
                            tableExists: false,
                            stats: null,
                            algorithm: 'UNKNOWN',
                            rebuilds: false,
                            blocksWrites: false,
                            blocksReads: false,
                            metadataOnly: false,
                            scansTable: false,
                            level: 'warn',
                            headline: 'mguard does not analyse this statement',
                            reason: 'It is not a DDL statement mguard recognises, so it is listed but not judged.',
                            notes: [],
                            duration: { seconds: null, text: 'not estimated' },
                            lockHolders: [],
                            pendingMdlWaiters: 0,
                            rewrite: { safeSql: null, ptOsc: null, ghOst: null, staged: null, notes: [] },
                            skipped: true,
                        });
                    }
                    continue;
                }
                index += 1;
                const tableRefs = (0, statements_1.statementTables)(stmt);
                const primaryRef = tableRefs[0] ?? null;
                const table = primaryRef ? projection.get(primaryRef) : null;
                const ctx = { caps, foreignKeyChecks, strictMode, table };
                const verdict = classifyStatement(stmt, ctx);
                const key = primaryRef ? (0, inspect_1.tableKey)(primaryRef.schema ?? defaultSchema ?? '', primaryRef.name) : null;
                const locks = key ? lockMap.get(key) : undefined;
                const duration = verdict.kind === 'CREATE TABLE'
                    ? { seconds: null, text: 'nothing to lock: the table does not exist yet' }
                    : (0, estimate_1.estimateDuration)(verdict.support, table, options.throughputMbS);
                const judged = judge(verdict.support, verdict.willFail, table, locks?.lockHolders ?? [], locks?.pendingMdlWaiters ?? 0, duration, options);
                const big = (table?.rowEstimate ?? 0) >= options.bigTableRows
                    || ((table?.dataLength ?? 0) + (table?.indexLength ?? 0)) >= options.bigTableMb * 1024 * 1024;
                const rewrite = (0, rewrite_1.buildRewrite)({
                    stmt,
                    support: verdict.support,
                    tableRef: primaryRef,
                    table,
                    target: connection?.target ?? {
                        url: options.url ?? '',
                        host: 'db.example.com',
                        port: 3306,
                        user: 'root',
                        database: defaultSchema,
                        ssl: false,
                    },
                    big,
                    foreignKeyChecks,
                });
                const notes = [...new Set([...verdict.notes, ...verdict.support.notes, ...rewrite.notes])];
                if (!offline && table && !table.exists) {
                    notes.push('the table does not exist on the server (yet); mguard judged the statement from the rules alone');
                }
                statements.push({
                    file,
                    line: stmt.line,
                    index,
                    sql: stmt.raw,
                    kind: verdict.kind,
                    table: primaryRef ? `${primaryRef.schema ?? defaultSchema ?? '?'}.${primaryRef.name}` : null,
                    tableExists: table?.exists ?? false,
                    stats: table
                        ? {
                            rows: table.rowEstimate,
                            rowsExact: options.exactRows,
                            dataBytes: table.dataLength,
                            indexBytes: table.indexLength,
                            totalBytes: table.dataLength + table.indexLength,
                            rowFormat: table.rowFormat,
                        }
                        : null,
                    algorithm: verdict.support.algorithm,
                    rebuilds: verdict.support.rebuilds,
                    blocksWrites: verdict.support.blocksWrites,
                    blocksReads: verdict.support.blocksReads,
                    metadataOnly: verdict.support.metadataOnly,
                    scansTable: verdict.support.scansTable,
                    level: judged.level,
                    headline: judged.headline,
                    reason: verdict.support.reason,
                    notes,
                    dataLoss: verdict.support.dataLoss,
                    willFail: verdict.willFail,
                    duration,
                    lockHolders: locks?.lockHolders ?? [],
                    pendingMdlWaiters: locks?.pendingMdlWaiters ?? 0,
                    rewrite,
                    skipped: false,
                });
                projection.apply(stmt);
            }
        }
    }
    finally {
        if (connection)
            await connection.close();
    }
    const summary = {
        total: statements.length,
        ok: statements.filter((s) => s.level === 'ok' && !s.skipped).length,
        warn: statements.filter((s) => s.level === 'warn' && !s.skipped).length,
        danger: statements.filter((s) => s.level === 'danger').length,
        skipped: statements.filter((s) => s.skipped).length,
    };
    let exitCode = 0;
    if (options.failOn === 'danger' && summary.danger > 0)
        exitCode = 1;
    if (options.failOn === 'warn' && (summary.danger > 0 || summary.warn > 0))
        exitCode = 1;
    return {
        tool: { name: 'mguard', version },
        startedAt: new Date().toISOString(),
        url: options.url ? (0, inspect_1.redactUrl)(options.url) : null,
        offline,
        server: offline
            ? { version: options.serverVersion, flavor: 'assumed', foreignKeyChecks, strictMode }
            : {
                version: `${caps.version.major}.${caps.version.minor}.${caps.version.patch}`,
                flavor: caps.flavor,
                foreignKeyChecks,
                strictMode,
            },
        files,
        statements,
        summary,
        warnings,
        exitCode,
    };
}
