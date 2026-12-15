"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.parseTarget = parseTarget;
exports.redactUrl = redactUrl;
exports.connect = connect;
exports.readCharsetMaxLen = readCharsetMaxLen;
exports.tableKey = tableKey;
exports.readTables = readTables;
exports.readOpenTransactions = readOpenTransactions;
exports.readTableLocks = readTableLocks;
exports.countRows = countRows;
exports.hasProcessPrivilege = hasProcessPrivilege;
/**
 * Everything that touches the database lives here.
 *
 * mguard is read-only by construction: the only statements it ever sends are
 * SELECTs against information_schema / performance_schema, plus two session
 * SETs (read-only transaction mode and a short lock_wait_timeout) so a stuck
 * metadata lock cannot hang the check itself.
 */
const promise_1 = __importDefault(require("mysql2/promise"));
const version_1 = require("./version");
function parseTarget(url) {
    const parsed = new URL(url);
    if (parsed.protocol !== 'mysql:' && parsed.protocol !== 'mysql2:') {
        throw new Error(`Unsupported URL scheme "${parsed.protocol}". Use mysql://user:password@host:3306/database`);
    }
    const sslParam = parsed.searchParams.get('ssl') ?? parsed.searchParams.get('ssl-mode');
    return {
        url,
        host: parsed.hostname || '127.0.0.1',
        port: parsed.port ? Number(parsed.port) : 3306,
        user: decodeURIComponent(parsed.username || 'root'),
        database: parsed.pathname && parsed.pathname !== '/' ? decodeURIComponent(parsed.pathname.slice(1)) : null,
        ssl: sslParam === 'true' || sslParam === 'required' || sslParam === 'REQUIRED',
    };
}
/** Hide the password so it can be printed and pasted into an issue. */
function redactUrl(url) {
    try {
        const parsed = new URL(url);
        if (parsed.password)
            parsed.password = '***';
        return parsed.toString();
    }
    catch {
        return url;
    }
}
async function connect(url) {
    const target = parseTarget(url);
    const password = (() => {
        try {
            return decodeURIComponent(new URL(url).password);
        }
        catch {
            return '';
        }
    })();
    const conn = await promise_1.default.createConnection({
        host: target.host,
        port: target.port,
        user: target.user,
        password,
        database: target.database ?? undefined,
        multipleStatements: false,
        connectTimeout: 15000,
        dateStrings: true,
        supportBigNumbers: true,
        bigNumberStrings: true,
        ...(target.ssl ? { ssl: { rejectUnauthorized: false } } : {}),
    });
    // Defence in depth: mguard never writes, and this makes an accidental write
    // fail instead of landing.
    try {
        await conn.query('SET SESSION TRANSACTION READ ONLY');
    }
    catch {
        /* older servers may not support it; the SELECT-only rule still holds */
    }
    try {
        await conn.query('SET SESSION lock_wait_timeout = 10');
    }
    catch {
        /* not fatal */
    }
    const [rows] = await conn.query('SELECT VERSION() AS version, @@version_comment AS comment, @@foreign_key_checks AS fk, @@sql_mode AS sql_mode');
    const row = rows[0] ?? {};
    const caps = (0, version_1.parseVersion)(String(row.version ?? '0.0.0'), String(row.comment ?? ''));
    const sqlMode = String(row.sql_mode ?? '');
    const server = {
        caps,
        foreignKeyChecks: Number(row.fk ?? 1) !== 0,
        strictMode: /STRICT_TRANS_TABLES|STRICT_ALL_TABLES/i.test(sqlMode),
        host: target.host,
        port: target.port,
        user: target.user,
        database: target.database,
    };
    return {
        conn,
        target,
        server,
        close: async () => {
            try {
                await conn.end();
            }
            catch {
                conn.destroy();
            }
        },
    };
}
async function readCharsetMaxLen(conn) {
    const [rows] = await conn.query('SELECT CHARACTER_SET_NAME AS name, MAXLEN AS maxlen FROM information_schema.CHARACTER_SETS');
    const out = {};
    for (const r of rows)
        out[String(r.name)] = Number(r.maxlen);
    return out;
}
function tableKey(schema, name) {
    return `${schema}.${name}`;
}
function placeholders(count) {
    return new Array(count).fill('?').join(', ');
}
async function readTables(conn, keys, charsetMaxLen) {
    const result = new Map();
    if (keys.length === 0)
        return result;
    const schemas = [...new Set(keys.map((k) => k.schema))];
    const names = [...new Set(keys.map((k) => k.name))];
    const filter = `TABLE_SCHEMA IN (${placeholders(schemas.length)}) AND TABLE_NAME IN (${placeholders(names.length)})`;
    const params = [...schemas, ...names];
    const [tableRows] = await conn.query(`SELECT TABLE_SCHEMA, TABLE_NAME, ENGINE, TABLE_ROWS, DATA_LENGTH, INDEX_LENGTH, DATA_FREE,
            ROW_FORMAT, TABLE_COLLATION, CREATE_OPTIONS
       FROM information_schema.TABLES WHERE ${filter}`, params);
    const [columnRows] = await conn.query(`SELECT TABLE_SCHEMA, TABLE_NAME, COLUMN_NAME, ORDINAL_POSITION, COLUMN_DEFAULT, IS_NULLABLE,
            DATA_TYPE, COLUMN_TYPE, CHARACTER_MAXIMUM_LENGTH, CHARACTER_SET_NAME, EXTRA
       FROM information_schema.COLUMNS WHERE ${filter} ORDER BY TABLE_SCHEMA, TABLE_NAME, ORDINAL_POSITION`, params);
    const [indexRows] = await conn.query(`SELECT TABLE_SCHEMA, TABLE_NAME, INDEX_NAME, NON_UNIQUE, INDEX_TYPE, SEQ_IN_INDEX, COLUMN_NAME
       FROM information_schema.STATISTICS WHERE ${filter} ORDER BY TABLE_SCHEMA, TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX`, params);
    const byKey = new Map();
    for (const r of tableRows) {
        const schema = String(r.TABLE_SCHEMA);
        const name = String(r.TABLE_NAME);
        const key = tableKey(schema, name);
        const model = {
            schema,
            name,
            exists: true,
            engine: r.ENGINE ? String(r.ENGINE) : null,
            rowEstimate: Number(r.TABLE_ROWS ?? 0),
            dataLength: Number(r.DATA_LENGTH ?? 0),
            indexLength: Number(r.INDEX_LENGTH ?? 0),
            dataFree: Number(r.DATA_FREE ?? 0),
            rowFormat: r.ROW_FORMAT ? String(r.ROW_FORMAT) : null,
            collation: r.TABLE_COLLATION ? String(r.TABLE_COLLATION) : null,
            createOptions: r.CREATE_OPTIONS ? String(r.CREATE_OPTIONS) : null,
            columns: [],
            indexes: [],
            hasFulltext: false,
            totalRowVersions: null,
            charsetMaxLen,
        };
        byKey.set(key, model);
        result.set(key, model);
    }
    for (const r of columnRows) {
        const model = byKey.get(tableKey(String(r.TABLE_SCHEMA), String(r.TABLE_NAME)));
        if (!model)
            continue;
        const extra = String(r.EXTRA ?? '');
        const column = {
            name: String(r.COLUMN_NAME),
            ordinal: Number(r.ORDINAL_POSITION),
            baseType: String(r.DATA_TYPE ?? '').toLowerCase(),
            typeText: String(r.COLUMN_TYPE ?? ''),
            maxChars: r.CHARACTER_MAXIMUM_LENGTH === null ? null : Number(r.CHARACTER_MAXIMUM_LENGTH),
            charset: r.CHARACTER_SET_NAME ? String(r.CHARACTER_SET_NAME) : null,
            nullable: String(r.IS_NULLABLE ?? 'YES').toUpperCase() === 'YES',
            hasDefault: r.COLUMN_DEFAULT !== null,
            defaultText: r.COLUMN_DEFAULT === null ? null : String(r.COLUMN_DEFAULT),
            autoIncrement: /auto_increment/i.test(extra),
            generatedStored: /STORED GENERATED/i.test(extra),
        };
        model.columns.push(column);
    }
    const indexMap = new Map();
    for (const r of indexRows) {
        const model = byKey.get(tableKey(String(r.TABLE_SCHEMA), String(r.TABLE_NAME)));
        if (!model)
            continue;
        const indexName = String(r.INDEX_NAME);
        const mapKey = `${model.schema}.${model.name}.${indexName}`;
        let index = indexMap.get(mapKey);
        if (!index) {
            const type = String(r.INDEX_TYPE ?? '');
            const kind = indexName === 'PRIMARY'
                ? 'primary'
                : /FULLTEXT/i.test(type)
                    ? 'fulltext'
                    : /SPATIAL/i.test(type)
                        ? 'spatial'
                        : Number(r.NON_UNIQUE) === 0
                            ? 'unique'
                            : 'index';
            index = { name: indexName, kind, columns: [] };
            indexMap.set(mapKey, index);
            model.indexes.push(index);
        }
        if (r.COLUMN_NAME)
            index.columns.push(String(r.COLUMN_NAME));
    }
    for (const model of result.values()) {
        model.hasFulltext = model.indexes.some((i) => i.kind === 'fulltext');
    }
    // TOTAL_ROW_VERSIONS exists on MySQL 8.0 only.
    try {
        const innoKeys = [...result.values()].map((m) => `${m.schema}/${m.name}`);
        const [versionRows] = await conn.query(`SELECT NAME, TOTAL_ROW_VERSIONS FROM information_schema.INNODB_TABLES WHERE NAME IN (${placeholders(innoKeys.length)})`, innoKeys);
        for (const r of versionRows) {
            const [schema, name] = String(r.NAME).split('/');
            const model = result.get(tableKey(schema, name));
            if (model)
                model.totalRowVersions = Number(r.TOTAL_ROW_VERSIONS ?? 0);
        }
    }
    catch {
        /* 5.7 and MariaDB do not have this view */
    }
    return result;
}
async function readOpenTransactions(conn, minSeconds) {
    const [rows] = await conn.query(`SELECT t.trx_id, t.trx_state, t.trx_started,
            TIMESTAMPDIFF(SECOND, t.trx_started, NOW()) AS age_seconds,
            t.trx_mysql_thread_id, t.trx_rows_locked, t.trx_rows_modified, t.trx_query,
            p.USER, p.HOST, p.DB, p.COMMAND, p.TIME, p.STATE, p.INFO
       FROM information_schema.INNODB_TRX t
       LEFT JOIN information_schema.PROCESSLIST p ON p.ID = t.trx_mysql_thread_id
      WHERE TIMESTAMPDIFF(SECOND, t.trx_started, NOW()) >= ?
      ORDER BY age_seconds DESC
      LIMIT 50`, [minSeconds]);
    return rows.map((r) => ({
        trxId: String(r.trx_id),
        state: String(r.trx_state ?? ''),
        startedAt: String(r.trx_started ?? ''),
        ageSeconds: Number(r.age_seconds ?? 0),
        threadId: r.trx_mysql_thread_id === null ? null : Number(r.trx_mysql_thread_id),
        rowsLocked: r.trx_rows_locked === null ? null : Number(r.trx_rows_locked),
        rowsModified: r.trx_rows_modified === null ? null : Number(r.trx_rows_modified),
        query: r.trx_query ? String(r.trx_query) : null,
        user: r.USER ? String(r.USER) : null,
        host: r.HOST ? String(r.HOST) : null,
        db: r.DB ? String(r.DB) : null,
        command: r.COMMAND ? String(r.COMMAND) : null,
        threadTime: r.TIME === null ? null : Number(r.TIME),
        threadState: r.STATE ? String(r.STATE) : null,
    }));
}
async function readTableLocks(conn, keys, transactions) {
    const out = new Map();
    if (keys.length === 0)
        return out;
    const byTrx = new Map(transactions.map((t) => [t.trxId, t]));
    const holders = new Map();
    const pending = new Map();
    const schemas = [...new Set(keys.map((k) => k.schema))];
    const names = [...new Set(keys.map((k) => k.name))];
    const filter = `OBJECT_SCHEMA IN (${placeholders(schemas.length)}) AND OBJECT_NAME IN (${placeholders(names.length)})`;
    const params = [...schemas, ...names];
    try {
        const [rows] = await conn.query(`SELECT DISTINCT OBJECT_SCHEMA, OBJECT_NAME, ENGINE_TRANSACTION_ID
         FROM performance_schema.data_locks WHERE ${filter}`, params);
        for (const r of rows) {
            const key = tableKey(String(r.OBJECT_SCHEMA), String(r.OBJECT_NAME));
            const trx = String(r.ENGINE_TRANSACTION_ID ?? '');
            if (!trx)
                continue;
            if (!holders.has(key))
                holders.set(key, new Set());
            holders.get(key).add(trx);
        }
    }
    catch {
        /* performance_schema.data_locks is 8.0+; try the 5.7 view */
        try {
            const innoTables = keys.map((k) => `${k.schema}/${k.name}`);
            const [rows] = await conn.query(`SELECT LOCK_TABLE, LOCK_TRX_ID FROM information_schema.INNODB_LOCKS WHERE LOCK_TABLE IN (${placeholders(innoTables.length)})`, innoTables);
            for (const r of rows) {
                const [schema, name] = String(r.LOCK_TABLE).split('/');
                const key = tableKey(schema, name);
                if (!holders.has(key))
                    holders.set(key, new Set());
                holders.get(key).add(String(r.LOCK_TRX_ID));
            }
        }
        catch {
            /* no lock view available: fall back to the global transaction list */
        }
    }
    try {
        const [rows] = await conn.query(`SELECT OBJECT_SCHEMA, OBJECT_NAME, COUNT(*) AS pending
         FROM performance_schema.metadata_locks
        WHERE OBJECT_TYPE = 'TABLE' AND LOCK_STATUS = 'PENDING' AND ${filter}
        GROUP BY OBJECT_SCHEMA, OBJECT_NAME`, params);
        for (const r of rows) {
            pending.set(tableKey(String(r.OBJECT_SCHEMA), String(r.OBJECT_NAME)), Number(r.pending ?? 0));
        }
    }
    catch {
        /* metadata_locks is 5.7+; ignore when unavailable */
    }
    for (const key of keys) {
        const k = tableKey(key.schema, key.name);
        const trxIds = holders.get(k) ?? new Set();
        const lockHolders = [];
        for (const trxId of trxIds) {
            const trx = byTrx.get(trxId);
            if (trx)
                lockHolders.push(trx);
        }
        out.set(k, {
            schema: key.schema,
            table: key.name,
            lockHolders,
            pendingMdlWaiters: pending.get(k) ?? 0,
        });
    }
    return out;
}
async function countRows(conn, schema, table) {
    const quote = (s) => `\`${s.replace(/`/g, '``')}\``;
    try {
        const [rows] = await conn.query(`SELECT COUNT(*) AS n FROM ${quote(schema)}.${quote(table)}`);
        return Number(rows[0]?.n ?? 0);
    }
    catch {
        return null;
    }
}
/** Whether this account can see other sessions' transactions (needs PROCESS). */
async function hasProcessPrivilege(conn) {
    try {
        const [rows] = await conn.query('SHOW GRANTS FOR CURRENT_USER()');
        const text = rows.map((r) => Object.values(r).join(' ')).join(' ').toUpperCase();
        return /\bALL PRIVILEGES\b/.test(text) || /\bPROCESS\b/.test(text);
    }
    catch {
        return false;
    }
}
