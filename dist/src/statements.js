"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.parseStatement = parseStatement;
exports.statementTables = statementTables;
const parse_1 = require("./parse");
const IGNORED_KEYWORDS = new Set(['SET', 'USE', 'INSERT', 'UPDATE', 'DELETE', 'SELECT', 'REPLACE', 'COMMIT', 'START', 'BEGIN', 'LOCK', 'UNLOCK', 'ANALYZE', 'FLUSH', 'CALL', 'DO', 'SHOW', 'DESCRIBE', 'DESC', 'EXPLAIN']);
function parseCreateIndex(tokens, raw, line) {
    let i = 1;
    let kind = 'index';
    if (tokens[i]?.upper === 'UNIQUE') {
        kind = 'unique';
        i += 1;
    }
    else if (tokens[i]?.upper === 'FULLTEXT') {
        kind = 'fulltext';
        i += 1;
    }
    else if (tokens[i]?.upper === 'SPATIAL') {
        kind = 'spatial';
        i += 1;
    }
    if (!(0, parse_1.isKeyword)(tokens[i], 'INDEX') && !(0, parse_1.isKeyword)(tokens[i], 'KEY'))
        return null;
    i += 1;
    const name = tokens[i]?.value;
    i += 1;
    if (tokens[i]?.upper === 'USING')
        i += 2;
    if (!(0, parse_1.isKeyword)(tokens[i], 'ON'))
        return null;
    const ref = (0, parse_1.parseTableRef)(tokens, i + 1);
    if (!ref)
        return null;
    i = ref.next;
    if (tokens[i]?.upper === 'USING')
        i += 2;
    const columns = [];
    const groupStart = tokens.findIndex((t, idx) => idx >= i && t.type === 'punct' && t.value === '(');
    if (groupStart >= 0) {
        let depth = 0;
        let current = [];
        for (let j = groupStart; j < tokens.length; j += 1) {
            const t = tokens[j];
            if (t.type === 'punct' && t.value === '(') {
                depth += 1;
                if (depth === 1)
                    continue;
            }
            if (t.type === 'punct' && t.value === ')') {
                depth -= 1;
                if (depth === 0) {
                    if (current.length)
                        columns.push(current.join(' '));
                    break;
                }
            }
            if (depth === 1 && t.type === 'punct' && t.value === ',') {
                if (current.length)
                    columns.push(current.join(' '));
                current = [];
                continue;
            }
            if (depth >= 1)
                current.push(t.value);
        }
    }
    return { type: 'create_index', raw, line, table: ref.ref, index: { name, kind, columns } };
}
function parseDropIndex(tokens, raw, line) {
    let i = 1;
    if (!(0, parse_1.isKeyword)(tokens[i], 'INDEX') && !(0, parse_1.isKeyword)(tokens[i], 'KEY'))
        return null;
    i += 1;
    const name = tokens[i]?.value ?? '';
    i += 1;
    if (!(0, parse_1.isKeyword)(tokens[i], 'ON'))
        return null;
    const ref = (0, parse_1.parseTableRef)(tokens, i + 1);
    if (!ref)
        return null;
    return { type: 'drop_index', raw, line, table: ref.ref, name };
}
function parseRenameTable(tokens, raw, line) {
    let i = 1;
    if (!(0, parse_1.isKeyword)(tokens[i], 'TABLE') && !(0, parse_1.isKeyword)(tokens[i], 'TABLES'))
        return null;
    i += 1;
    const groups = (0, parse_1.splitTopLevel)(tokens.slice(i), ',');
    const pairs = [];
    for (const group of groups) {
        const from = (0, parse_1.parseTableRef)(group, 0);
        if (!from)
            continue;
        const j = from.next;
        if (!(0, parse_1.isKeyword)(group[j], 'TO'))
            continue;
        const to = (0, parse_1.parseTableRef)(group, j + 1);
        if (!to)
            continue;
        pairs.push({ from: from.ref, to: to.ref });
    }
    if (pairs.length === 0)
        return null;
    return { type: 'rename_table', raw, line, pairs };
}
function parseStatement(stmt) {
    const tokens = stmt.tokens;
    const first = tokens[0];
    const u = first?.upper ?? '';
    const raw = stmt.text;
    const line = stmt.line;
    if (u === 'ALTER') {
        const alter = (0, parse_1.parseAlterTable)(tokens, raw, line, stmt.source);
        if (alter)
            return alter;
        return { type: 'other', raw, line, keyword: 'ALTER', ignored: false };
    }
    if (u === 'CREATE') {
        let i = 1;
        while (tokens[i] && ['TEMPORARY', 'OR', 'REPLACE'].includes(tokens[i].upper))
            i += 1;
        if (tokens[i]?.upper === 'INDEX' || tokens[i]?.upper === 'KEY'
            || ['UNIQUE', 'FULLTEXT', 'SPATIAL'].includes(tokens[i]?.upper ?? '')) {
            const parsed = parseCreateIndex(tokens, raw, line);
            if (parsed)
                return parsed;
        }
        if (tokens[i]?.upper === 'TABLE') {
            let j = i + 1;
            let ifNotExists = false;
            if (tokens[j]?.upper === 'IF') {
                ifNotExists = true;
                j += 3;
            }
            const ref = (0, parse_1.parseTableRef)(tokens, j);
            if (ref)
                return { type: 'create_table', raw, line, table: ref.ref, ifNotExists };
        }
        return { type: 'other', raw, line, keyword: 'CREATE', ignored: true };
    }
    if (u === 'DROP') {
        let i = 1;
        if (tokens[i]?.upper === 'TEMPORARY')
            i += 1;
        if (tokens[i]?.upper === 'INDEX' || tokens[i]?.upper === 'KEY') {
            const parsed = parseDropIndex(tokens, raw, line);
            if (parsed)
                return parsed;
        }
        if (tokens[i]?.upper === 'TABLE' || tokens[i]?.upper === 'TABLES') {
            let j = i + 1;
            if (tokens[j]?.upper === 'IF')
                j += 2;
            const groups = (0, parse_1.splitTopLevel)(tokens.slice(j), ',');
            const tables = [];
            for (const g of groups) {
                const ref = (0, parse_1.parseTableRef)(g, 0);
                if (ref)
                    tables.push(ref.ref);
            }
            return { type: 'drop_table', raw, line, tables };
        }
        return { type: 'other', raw, line, keyword: 'DROP', ignored: false };
    }
    if (u === 'RENAME') {
        const parsed = parseRenameTable(tokens, raw, line);
        if (parsed)
            return parsed;
        return { type: 'other', raw, line, keyword: 'RENAME', ignored: false };
    }
    if (u === 'TRUNCATE') {
        let i = 1;
        if (tokens[i]?.upper === 'TABLE')
            i += 1;
        const ref = (0, parse_1.parseTableRef)(tokens, i);
        if (ref)
            return { type: 'truncate', raw, line, table: ref.ref };
        return { type: 'other', raw, line, keyword: 'TRUNCATE', ignored: false };
    }
    if (u === 'OPTIMIZE' || u === 'ANALYZE') {
        let i = 1;
        while (tokens[i] && ['NO_WRITE_TO_BINLOG', 'LOCAL'].includes(tokens[i].upper))
            i += 1;
        if (tokens[i]?.upper === 'TABLE') {
            const groups = (0, parse_1.splitTopLevel)(tokens.slice(i + 1), ',');
            const tables = [];
            for (const g of groups) {
                const ref = (0, parse_1.parseTableRef)(g, 0);
                if (ref)
                    tables.push(ref.ref);
            }
            if (u === 'OPTIMIZE')
                return { type: 'optimize', raw, line, tables };
        }
        return { type: 'other', raw, line, keyword: u, ignored: true };
    }
    return { type: 'other', raw, line, keyword: u, ignored: IGNORED_KEYWORDS.has(u) };
}
function statementTables(stmt) {
    switch (stmt.type) {
        case 'alter_table':
        case 'create_index':
        case 'drop_index':
        case 'truncate':
        case 'create_table':
            return [stmt.table];
        case 'drop_table':
            return stmt.tables;
        case 'optimize':
            return stmt.tables;
        case 'rename_table':
            return stmt.pairs.flatMap((p) => [p.from, p.to]);
        default:
            return [];
    }
}
