"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.classifyOp = classifyOp;
exports.classifyAlter = classifyAlter;
/**
 * The rules engine.
 *
 * Every rule here comes from the MySQL 8.0 manual, section 17.12.1 "Online DDL
 * Operations" (the support matrix), plus the ALTER TABLE notes on ALGORITHM and
 * LOCK. The behaviour of ALGORITHM/LOCK combinations was also checked against a
 * real MySQL 8.0.40 server: for example ALGORITHM=INSTANT together with
 * LOCK=NONE is rejected with error 1221, and adding a foreign key with
 * foreign_key_checks=1 is rejected for INPLACE with error 1846.
 *
 * When a fact is not known (missing table, unknown clause) the classifier
 * assumes the worst case rather than the best.
 */
const parse_1 = require("./parse");
const version_1 = require("./version");
const RANK = { INSTANT: 0, INPLACE: 1, COPY: 2 };
function base(algorithm) {
    return {
        algorithm,
        rebuilds: algorithm !== 'INSTANT',
        blocksWrites: algorithm === 'COPY',
        blocksReads: false,
        metadataOnly: algorithm === 'INSTANT',
        scansTable: false,
        suggestedClause: null,
        reason: '',
        notes: [],
    };
}
function instantSupport(reason, extra = {}) {
    return { ...base('INSTANT'), rebuilds: false, blocksWrites: false, metadataOnly: true, suggestedClause: 'ALGORITHM=INSTANT', reason, ...extra };
}
function inplaceMeta(reason, extra = {}) {
    return { ...base('INPLACE'), rebuilds: false, blocksWrites: false, metadataOnly: true, suggestedClause: 'ALGORITHM=INPLACE, LOCK=NONE', reason, ...extra };
}
function inplaceRebuild(reason, extra = {}) {
    return { ...base('INPLACE'), rebuilds: true, blocksWrites: false, metadataOnly: false, suggestedClause: 'ALGORITHM=INPLACE, LOCK=NONE', reason, ...extra };
}
function inplaceShared(reason, extra = {}) {
    return {
        ...base('INPLACE'),
        rebuilds: extra.rebuilds ?? false,
        blocksWrites: true,
        metadataOnly: false,
        suggestedClause: 'ALGORITHM=INPLACE, LOCK=SHARED',
        reason,
        ...extra,
    };
}
function copySupport(reason, extra = {}) {
    return {
        ...base('COPY'),
        rebuilds: true,
        blocksWrites: true,
        blocksReads: false,
        metadataOnly: false,
        suggestedClause: 'ALGORITHM=COPY',
        reason,
        ...extra,
    };
}
/** Bytes used for the length prefix of a VARCHAR/BINARY column. */
function lengthBytes(byteLength) {
    return byteLength > 255 ? 2 : 1;
}
function charByteLength(chars, charset, maxLen) {
    const perChar = charset ? maxLen[charset] ?? 4 : 4;
    return chars * perChar;
}
function enumMembers(text) {
    const out = [];
    const re = /'((?:[^'\\]|\\.|'')*)'/g;
    let m;
    while ((m = re.exec(text)) !== null) {
        out.push(m[1].replace(/''/g, "'").replace(/\\(.)/g, '$1'));
    }
    return out;
}
function storageBytesForEnum(count) {
    return count > 255 ? 2 : 1;
}
function storageBytesForSet(count) {
    return Math.min(8, Math.max(1, Math.ceil(count / 8)));
}
function defMembers(def) {
    if (def.args.length === 0)
        return [];
    return def.args.map((a) => a.replace(/^'/, '').replace(/'$/, '').replace(/''/g, "'"));
}
function findLive(table, name) {
    return table?.columns.find((c) => c.name.toLowerCase() === name.toLowerCase());
}
/**
 * Decide what a MODIFY/CHANGE column definition costs, by comparing it with the
 * column as it exists on the server. This is why mguard needs a live connection:
 * "MODIFY c INT" is free if c is already INT and a full copy if it is not.
 */
function compareColumnDef(def, live, ctx) {
    const table = ctx.table;
    if (!live) {
        return copySupport(`column "${def.name}" was not found on the live table, so mguard cannot tell whether this changes the type. Assuming the worst: a table copy.`, { notes: ['If an earlier statement in the same run creates the column, run mguard again after that statement is applied.'] });
    }
    const liveBase = live.baseType.toLowerCase();
    const newBase = def.baseType;
    const typeChanged = liveBase !== newBase && !(liveBase === 'integer' && newBase === 'int');
    if (typeChanged) {
        return copySupport(`changing the type from ${live.typeText} to ${def.typeText} rewrites every row with ALGORITHM=COPY, and writes are blocked for the whole copy.`, { notes: ['A type change cannot be done in place on any MySQL version. See the staged rewrite below.'] });
    }
    const notes = [];
    if ((0, parse_1.isStringType)(newBase) && (newBase === 'char' || newBase === 'varchar' || newBase === 'binary' || newBase === 'varbinary')) {
        const newChars = def.args.length ? Number.parseInt(def.args[0], 10) : null;
        const liveChars = live.maxChars;
        if (newChars !== null && Number.isFinite(newChars) && liveChars !== null) {
            const charset = def.charset ?? live.charset;
            const newBytes = charByteLength(newChars, charset, table?.charsetMaxLen ?? {});
            const liveBytes = charByteLength(liveChars, charset, table?.charsetMaxLen ?? {});
            if (newBytes > liveBytes) {
                if (lengthBytes(newBytes) === lengthBytes(liveBytes)) {
                    return inplaceMeta(`extending ${live.typeText} to ${def.typeText} keeps the same length-byte width, so only the data dictionary changes (ALGORITHM=INPLACE, LOCK=NONE).`);
                }
                return copySupport(`extending ${live.typeText} to ${def.typeText} crosses the 255-byte length boundary (${liveBytes} to ${newBytes} bytes), so the length prefix grows from 1 byte to 2 and the table must be copied.`, { notes: ['Workaround: add a new column with the larger type and backfill, or accept a copy on a replica-sized table.'] });
            }
            if (newBytes < liveBytes) {
                return copySupport(`shrinking ${live.typeText} to ${def.typeText} is not supported in place; MySQL copies the table and blocks writes.`, { dataLoss: `values longer than the new length are truncated or the statement fails under strict SQL mode` });
            }
        }
    }
    if (newBase === 'enum' || newBase === 'set') {
        const newMembers = defMembers(def);
        const oldMembers = enumMembers(live.typeText);
        const appended = newMembers.length >= oldMembers.length
            && oldMembers.every((m, i) => newMembers[i] === m);
        const oldBytes = newBase === 'enum' ? storageBytesForEnum(oldMembers.length) : storageBytesForSet(oldMembers.length);
        const newBytes = newBase === 'enum' ? storageBytesForEnum(newMembers.length) : storageBytesForSet(newMembers.length);
        if (appended && oldBytes === newBytes) {
            return instantSupport(`adding ${newBase.toUpperCase()} members at the end of the list keeps the storage size at ${newBytes} byte(s), so this is a metadata change.`);
        }
        return copySupport(`changing ${newBase.toUpperCase()} members in the middle of the list (or crossing a storage size) renumbers or resizes values, so the table must be copied.`);
    }
    const nullabilityChanged = def.nullable !== undefined && def.nullable !== live.nullable;
    const autoIncChanged = def.autoIncrement !== live.autoIncrement;
    const positionChanged = def.position !== undefined;
    if (positionChanged) {
        return inplaceRebuild('moving the column with FIRST/AFTER rewrites the row layout, so the table is rebuilt (writes continue with LOCK=NONE).');
    }
    if (nullabilityChanged) {
        const direction = def.nullable ? 'NULL' : 'NOT NULL';
        return inplaceRebuild(`changing the column to ${direction} rebuilds the table; writes continue but every row is rewritten.`, {
            notes: !def.nullable
                ? ['Making a column NOT NULL fails if any row currently holds NULL. Count them first: SELECT COUNT(*) FROM table WHERE column IS NULL.']
                : [],
            dataLoss: undefined,
        });
    }
    if (autoIncChanged) {
        return inplaceRebuild('adding or removing AUTO_INCREMENT rebuilds the table.');
    }
    if (def.hasDefault && !live.hasDefault) {
        notes.push('this adds a DEFAULT, which only changes the data dictionary.');
    }
    if (def.hasDefault || live.hasDefault) {
        const newDefault = def.hasDefault ? (def.defaultValue ?? 'NULL') : 'NULL';
        const oldDefault = live.hasDefault ? (live.defaultText ?? 'NULL') : 'NULL';
        if (newDefault !== oldDefault) {
            return instantSupport('only the DEFAULT changes, and defaults live in the data dictionary, so no row is touched.');
        }
    }
    return inplaceMeta('the definition matches the live column, so MySQL only touches the data dictionary (no rebuild).', { notes });
}
function classifyOp(op, ctx) {
    const caps = ctx.caps;
    const table = ctx.table;
    switch (op.kind) {
        case 'add_column': {
            const col = op.column;
            if (col.generated?.stored) {
                return copySupport('adding a STORED generated column evaluates the expression for every existing row, which only ALGORITHM=COPY can do.');
            }
            if (col.autoIncrement) {
                return inplaceRebuild('adding an AUTO_INCREMENT column reorganises the rows and MySQL requires at least LOCK=SHARED, so writes stop for the rebuild.', { blocksWrites: true, suggestedClause: 'ALGORITHM=INPLACE, LOCK=SHARED' });
            }
            const blocked = [];
            if (!caps.instant) {
                blocked.push(`ALGORITHM=INSTANT does not exist on ${(0, version_1.versionLabel)(caps)} (it arrived in 8.0.12), so ADD COLUMN uses INPLACE and rebuilds the table`);
            }
            else {
                if (col.position && !caps.instantAddAnywhere) {
                    blocked.push('adding a column anywhere other than the last position needs MySQL 8.0.29+ for INSTANT');
                }
                if (table?.hasFulltext)
                    blocked.push('the table has a FULLTEXT index, which rules out INSTANT');
                if (table?.rowFormat === 'COMPRESSED')
                    blocked.push('ROW_FORMAT=COMPRESSED rules out INSTANT');
                if ((table?.totalRowVersions ?? 0) >= caps.instantMaxRowVersions) {
                    blocked.push(`the table already uses ${table?.totalRowVersions} instant row versions (limit ${caps.instantMaxRowVersions}), so it needs a rebuild`);
                }
            }
            const notes = [];
            if (col.unique || col.primaryKey) {
                notes.push('the column also gets a UNIQUE/PRIMARY index, so MySQL has to scan the table to check for duplicates before the change finishes');
            }
            if (blocked.length === 0) {
                return instantSupport(`ADD COLUMN is metadata-only on ${(0, version_1.versionLabel)(caps)}: existing rows are not touched and the new column reads its DEFAULT (or NULL).`, { notes });
            }
            return inplaceRebuild(`ADD COLUMN rebuilds the whole table here: ${blocked.join('; ')}. Writes continue with LOCK=NONE, but every row is copied.`, { notes });
        }
        case 'drop_column': {
            const dataLoss = `column "${op.column}" and everything stored in it are gone; MySQL has no undo for this`;
            if (!caps.instantDropColumn) {
                return inplaceRebuild(`DROP COLUMN rebuilds the table on ${(0, version_1.versionLabel)(caps)} (INSTANT DROP COLUMN arrived in 8.0.29). Writes continue, but every row is rewritten.`, { dataLoss });
            }
            if (table?.hasFulltext || table?.rowFormat === 'COMPRESSED') {
                return inplaceRebuild('DROP COLUMN cannot use INSTANT on this table because of its FULLTEXT index or compressed row format, so the table is rebuilt.', { dataLoss });
            }
            return instantSupport('DROP COLUMN is metadata-only on this server: the column is hidden from new rows instantly.', { dataLoss });
        }
        case 'modify_column':
            return compareColumnDef(op.column, findLive(table, op.column.name), ctx);
        case 'change_column': {
            const live = findLive(table, op.from);
            if (!live) {
                return copySupport(`column "${op.from}" was not found on the live table, so mguard cannot tell what this CHANGE does. Assuming a table copy.`);
            }
            const renamed = op.from.toLowerCase() !== op.column.name.toLowerCase();
            const typeSame = live.baseType.toLowerCase() === op.column.baseType;
            if (typeSame && renamed) {
                const instant = caps.instantRenameColumn
                    ? instantSupport(`renaming "${op.from}" to "${op.column.name}" keeps the type, so it is a metadata-only change on ${(0, version_1.versionLabel)(caps)}.`)
                    : inplaceMeta(`renaming "${op.from}" to "${op.column.name}" keeps the type, so MySQL only updates the data dictionary (INPLACE, LOCK=NONE).`);
                return instant;
            }
            if (typeSame && !renamed) {
                return compareColumnDef(op.column, live, ctx);
            }
            return copySupport(`CHANGE from ${live.typeText} to ${op.column.typeText}${renamed ? ` (and renaming to "${op.column.name}")` : ''} changes the column type, which requires ALGORITHM=COPY and blocks writes for the whole copy.`);
        }
        case 'rename_column':
            return caps.instantRenameColumn
                ? instantSupport(`RENAME COLUMN only updates the data dictionary on ${(0, version_1.versionLabel)(caps)}.`)
                : inplaceMeta('RENAME COLUMN only updates the data dictionary (INPLACE, LOCK=NONE).');
        case 'alter_default':
            return instantSupport('changing a column DEFAULT only rewrites the data dictionary; no row is read.');
        case 'add_index': {
            const idx = op.index;
            const cols = idx.columns.join(', ');
            if (idx.kind === 'primary') {
                return inplaceRebuild(`adding a PRIMARY KEY (${cols}) rebuilds the clustered index, which copies the table. Writes continue with LOCK=NONE, but MySQL also needs a strict SQL_MODE for INPLACE.`);
            }
            if (idx.kind === 'fulltext') {
                const first = !table?.hasFulltext;
                return inplaceShared(first
                    ? `the first FULLTEXT index on this table needs a table rebuild and LOCK=SHARED, so writes stop while it builds.`
                    : 'adding another FULLTEXT index still requires LOCK=SHARED, so writes stop while it builds.', { rebuilds: first, scansTable: true, notes: ['Consider building it on a replica or during a write freeze window.'] });
            }
            if (idx.kind === 'spatial') {
                return inplaceShared('SPATIAL index creation requires LOCK=SHARED, so writes stop while it builds.', { scansTable: true });
            }
            if (idx.kind === 'unique') {
                return inplaceMeta(`building the UNIQUE index (${cols}) is online: writes continue with ALGORITHM=INPLACE, LOCK=NONE. It reads the whole table, and it fails at the end if duplicates exist.`, { scansTable: true, metadataOnly: false, notes: ['Check for duplicates first: SELECT the columns, COUNT(*) ... GROUP BY ... HAVING COUNT(*) > 1.'] });
            }
            return inplaceMeta(`adding a secondary index (${cols}) is online: writes continue with ALGORITHM=INPLACE, LOCK=NONE. The table is read end to end, which costs IO and can lag replicas.`, { scansTable: true, metadataOnly: false });
        }
        case 'drop_index': {
            if (op.primary) {
                return copySupport('dropping the PRIMARY KEY without adding a new one in the same statement is only supported with ALGORITHM=COPY, which rewrites the table and blocks writes.');
            }
            return inplaceMeta('dropping an index only updates the data dictionary (ALGORITHM=INPLACE, LOCK=NONE).');
        }
        case 'rename_index':
            return inplaceMeta('renaming an index only updates the data dictionary.');
        case 'add_foreign_key': {
            if (ctx.foreignKeyChecks) {
                return copySupport('with foreign_key_checks=1 MySQL cannot add a foreign key online: it answers error 1846 "Adding foreign keys needs foreign_key_checks=OFF" and falls back to ALGORITHM=COPY, which rewrites the table and blocks writes.', {
                    notes: [
                        'Adding the index on the referencing column separately, then the constraint with foreign_key_checks=0, keeps it online.',
                    ],
                });
            }
            return inplaceMeta('with foreign_key_checks=0 the foreign key can be added in place (ALGORITHM=INPLACE, LOCK=NONE).');
        }
        case 'drop_foreign_key':
            return inplaceMeta('dropping a foreign key only updates the data dictionary.');
        case 'add_check':
            return inplaceMeta('adding a CHECK constraint only updates the data dictionary.');
        case 'drop_check':
            return inplaceMeta('dropping a CHECK constraint only updates the data dictionary.');
        case 'rename_table':
            return caps.instantRenameTable
                ? instantSupport('renaming a table only rewrites the data dictionary, but it still takes an exclusive metadata lock, so any open transaction in front of it blocks the rename and everything queued behind it.')
                : inplaceMeta('renaming a table only rewrites the data dictionary (INPLACE), behind an exclusive metadata lock.');
        case 'auto_increment':
            return inplaceMeta('changing the AUTO_INCREMENT counter is an in-memory value; no row is read or written.');
        case 'row_format':
            return inplaceRebuild(`changing ROW_FORMAT to ${op.value || '(unset)'} rewrites the table.`);
        case 'key_block_size':
            return inplaceRebuild('changing KEY_BLOCK_SIZE rewrites the table.');
        case 'engine':
            return inplaceRebuild(`changing the storage engine to ${op.value || '(unset)'} rewrites the table.`);
        case 'force':
            return inplaceRebuild('FORCE rebuilds the table (it is a no-op rebuild, but it still copies every row).');
        case 'convert_charset':
            return inplaceRebuild(`CONVERT TO CHARACTER SET ${op.charset || '(unset)'} rewrites every string column, and MySQL does not permit concurrent DML during the conversion, so writes stop.`, { blocksWrites: true, suggestedClause: 'ALGORITHM=INPLACE, LOCK=SHARED' });
        case 'charset': {
            const current = table?.collation?.split('_')[0] ?? null;
            if (current && op.charset && current.toLowerCase() === op.charset.toLowerCase()) {
                return inplaceMeta('the table already uses this character set, so only the default is recorded.');
            }
            return inplaceRebuild('changing the table character set rebuilds the table when the encoding actually changes.');
        }
        case 'order_by':
            return copySupport('ALTER TABLE ... ORDER BY rewrites the table in the requested order (ALGORITHM=COPY).');
        case 'partition': {
            if (op.action === 'add')
                return inplaceMeta('adding a partition only updates the data dictionary.');
            if (op.action === 'drop') {
                return inplaceMeta('dropping a partition only updates the data dictionary, but the rows in it are deleted permanently.', {
                    dataLoss: 'every row in the dropped partition is deleted',
                });
            }
            return inplaceRebuild('reorganising partitions rewrites the affected partitions.');
        }
        case 'tablespace':
            return copySupport(`ALTER TABLE ... ${op.action} TABLESPACE takes the table offline; reads and writes both stop until it finishes.`, {
                blocksReads: true,
            });
        case 'index_visibility':
            return inplaceMeta('changing index visibility only updates the data dictionary.');
        case 'stats':
            return inplaceMeta('changing statistics options only updates the data dictionary.');
        case 'algorithm':
        case 'lock':
            return instantSupport('statement modifier');
        case 'unknown':
        default:
            return copySupport(`mguard does not recognise this clause (${op.text ?? 'unknown'}), so it assumes the worst case: a table copy that blocks writes.`, { notes: ['Please report the statement so the rule can be added.'] });
    }
}
function worstSupport(list) {
    const algorithm = list.reduce((acc, s) => (RANK[s.algorithm] > RANK[acc] ? s.algorithm : acc), 'INSTANT');
    const rebuilds = list.some((s) => s.rebuilds);
    const blocksWrites = list.some((s) => s.blocksWrites);
    const blocksReads = list.some((s) => s.blocksReads);
    const metadataOnly = list.every((s) => s.metadataOnly) && !rebuilds;
    let suggestedClause;
    if (algorithm === 'INSTANT')
        suggestedClause = 'ALGORITHM=INSTANT';
    else if (algorithm === 'COPY')
        suggestedClause = 'ALGORITHM=COPY';
    else
        suggestedClause = blocksWrites ? 'ALGORITHM=INPLACE, LOCK=SHARED' : 'ALGORITHM=INPLACE, LOCK=NONE';
    const reasons = list.map((s) => s.reason).filter(Boolean);
    const notes = list.flatMap((s) => s.notes);
    const dataLoss = list.map((s) => s.dataLoss).filter(Boolean).join('; ') || undefined;
    return {
        algorithm,
        rebuilds,
        blocksWrites,
        blocksReads,
        metadataOnly,
        scansTable: list.some((s) => s.scansTable),
        suggestedClause,
        reason: reasons.length === 1 ? reasons[0] : reasons.join(' '),
        notes,
        dataLoss,
    };
}
function classifyAlter(stmt, ctx) {
    const ops = stmt.clauses.filter((c) => c.op.kind !== 'algorithm' && c.op.kind !== 'lock');
    const notes = [];
    if (ops.length === 0) {
        return {
            support: inplaceMeta('no operation found in this ALTER TABLE'),
            clauses: [],
            notes: ['mguard found no operation in this ALTER TABLE statement.'],
        };
    }
    // Dropping a primary key while adding another one in the same statement is
    // supported in place; on its own it needs a copy.
    const dropsPk = ops.some((c) => c.op.kind === 'drop_index' && c.op.primary);
    const addsPk = ops.some((c) => c.op.kind === 'add_index' && c.op.index.kind === 'primary');
    const clauses = ops.map((clause) => {
        let support = classifyOp(clause.op, ctx);
        if (dropsPk && addsPk && clause.op.kind === 'drop_index' && clause.op.primary) {
            support = inplaceRebuild('dropping the PRIMARY KEY together with adding a new one in the same statement can be done in place (the clustered index is still rebuilt).');
        }
        return { clause, support };
    });
    const support = worstSupport(clauses.map((c) => c.support));
    if (clauses.length > 1 && support.algorithm !== 'INSTANT' && clauses.some((c) => c.support.algorithm === 'INSTANT')) {
        notes.push('MySQL applies one algorithm to the whole statement, so the INSTANT clauses lose their instant path because another clause needs a rebuild.');
    }
    // Validate what the author asked for against what the server can do.
    let willFail;
    const explicitAlgorithm = stmt.algorithm?.toUpperCase();
    const explicitLock = stmt.lock?.toUpperCase();
    if (explicitAlgorithm === 'INSTANT') {
        const blocking = clauses.filter((c) => c.support.algorithm !== 'INSTANT');
        if (blocking.length > 0) {
            willFail = {
                code: '1846',
                message: `ALGORITHM=INSTANT is not supported for this operation: ${blocking.map((b) => b.clause.raw).join('; ')}. MySQL will reject the statement (error 1846) instead of running it.`,
            };
        }
        if (explicitLock) {
            willFail = {
                code: '1221',
                message: `ALGORITHM=INSTANT cannot be combined with LOCK=${explicitLock}: MySQL answers "Incorrect usage of ALGORITHM=INSTANT and LOCK=NONE/SHARED/EXCLUSIVE" (error 1221).`,
            };
        }
    }
    else if (explicitAlgorithm && RANK[explicitAlgorithm] !== undefined && RANK[explicitAlgorithm] < RANK[support.algorithm]) {
        willFail = {
            code: '1846',
            message: `ALGORITHM=${explicitAlgorithm} is not supported for this operation; MySQL will reject the statement with error 1846 and suggest ${support.algorithm}.`,
        };
    }
    else if (explicitAlgorithm === 'COPY' && support.algorithm !== 'COPY') {
        notes.push(`you asked for ALGORITHM=COPY, which forces the slow path even though ${support.algorithm} would work here.`);
        // Pinning COPY means the statement really does copy the table and block writes.
        support.algorithm = 'COPY';
        support.rebuilds = true;
        support.blocksWrites = true;
        support.metadataOnly = false;
        support.scansTable = false;
        support.suggestedClause = 'ALGORITHM=COPY';
        support.reason = 'you pinned ALGORITHM=COPY, so MySQL copies the table and blocks writes even though this change has a faster path.';
    }
    else if (explicitAlgorithm === 'INPLACE' && support.algorithm === 'INSTANT') {
        const rebuilding = clauses.some((c) => c.clause.op.kind === 'add_column' || c.clause.op.kind === 'drop_column');
        if (!rebuilding)
            notes.push('you asked for ALGORITHM=INPLACE, which is fine here but pins the slower path.');
        support.algorithm = 'INPLACE';
        support.metadataOnly = rebuilding ? false : support.metadataOnly;
        support.rebuilds = rebuilding;
        if (rebuilding) {
            support.reason = 'you pinned ALGORITHM=INPLACE, and INPLACE rebuilds the table for ADD/DROP COLUMN. Without the clause MySQL would take the INSTANT path and touch no row at all.';
            support.suggestedClause = 'ALGORITHM=INSTANT';
        }
    }
    if (!willFail && explicitLock === 'NONE' && support.blocksWrites) {
        willFail = {
            code: '1846',
            message: 'LOCK=NONE is not supported for this operation because MySQL needs to block writes; it answers error 1846 and suggests LOCK=SHARED.',
        };
    }
    if (!willFail && explicitLock === 'NONE' && support.algorithm === 'COPY') {
        willFail = {
            code: '1846',
            message: 'ALGORITHM=COPY does not support LOCK=NONE; MySQL answers error 1846.',
        };
    }
    return { support: { ...support, notes }, clauses, willFail, notes };
}
