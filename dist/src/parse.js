"use strict";
/**
 * A small, purpose-built SQL reader.
 *
 * It does not try to be a full MySQL grammar. It understands exactly what a
 * migration file contains: statements, ALTER TABLE clause lists, column
 * definitions and index definitions, well enough to tell an INSTANT metadata
 * change from a table copy. Anything it does not recognise is reported as
 * "unknown", never guessed as safe.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.tokenize = tokenize;
exports.splitStatements = splitStatements;
exports.parseTableRef = parseTableRef;
exports.isStringType = isStringType;
exports.parseColumnDef = parseColumnDef;
exports.splitTopLevel = splitTopLevel;
exports.isKeyword = isKeyword;
exports.parseAlterTable = parseAlterTable;
const PUNCT = new Set([
    ',', '(', ')', ';', '.', '=', '<', '>', '!', '+', '-', '*', '/', '%', '&', '|', '^', '~', ':', '@', '?',
]);
function tokenize(sql) {
    const tokens = [];
    let i = 0;
    let line = 1;
    const n = sql.length;
    const push = (type, start, end, value, raw, tokenLine) => {
        tokens.push({ type, text: raw, value, upper: value.toUpperCase(), start, end, line: tokenLine });
    };
    while (i < n) {
        const c = sql[i];
        if (c === '\n') {
            line += 1;
            i += 1;
            continue;
        }
        if (c === ' ' || c === '\t' || c === '\r' || c === '\f' || c === '\v') {
            i += 1;
            continue;
        }
        // -- line comment (MySQL requires whitespace or end of input after --)
        if (c === '-' && sql[i + 1] === '-') {
            const after = sql[i + 2];
            if (after === undefined || after === ' ' || after === '\t' || after === '\n' || after === '\r') {
                while (i < n && sql[i] !== '\n')
                    i += 1;
                continue;
            }
        }
        if (c === '#') {
            while (i < n && sql[i] !== '\n')
                i += 1;
            continue;
        }
        if (c === '/' && sql[i + 1] === '*') {
            const startLine = line;
            i += 2;
            while (i < n && !(sql[i] === '*' && sql[i + 1] === '/')) {
                if (sql[i] === '\n')
                    line += 1;
                i += 1;
            }
            i += 2;
            void startLine;
            continue;
        }
        // quoted identifier
        if (c === '`') {
            const start = i;
            const startLine = line;
            i += 1;
            let value = '';
            while (i < n) {
                if (sql[i] === '`') {
                    if (sql[i + 1] === '`') {
                        value += '`';
                        i += 2;
                        continue;
                    }
                    i += 1;
                    break;
                }
                if (sql[i] === '\n')
                    line += 1;
                value += sql[i];
                i += 1;
            }
            push('ident', start, i, value, sql.slice(start, i), startLine);
            continue;
        }
        // string literal
        if (c === "'" || c === '"') {
            const quote = c;
            const start = i;
            const startLine = line;
            i += 1;
            let value = '';
            while (i < n) {
                const d = sql[i];
                if (d === '\\' && i + 1 < n) {
                    const esc = sql[i + 1];
                    const map = { n: '\n', t: '\t', r: '\r', '0': '\0', b: '\b', Z: '\x1a' };
                    value += map[esc] ?? esc;
                    i += 2;
                    continue;
                }
                if (d === quote) {
                    if (sql[i + 1] === quote) {
                        value += quote;
                        i += 2;
                        continue;
                    }
                    i += 1;
                    break;
                }
                if (d === '\n')
                    line += 1;
                value += d;
                i += 1;
            }
            push('string', start, i, value, sql.slice(start, i), startLine);
            continue;
        }
        // number
        if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(sql[i + 1] ?? ''))) {
            const start = i;
            while (i < n && /[0-9a-fA-FxX.]/.test(sql[i]))
                i += 1;
            push('number', start, i, sql.slice(start, i), sql.slice(start, i), line);
            continue;
        }
        // word: identifier or keyword. MySQL identifiers may contain $ and non-ASCII letters.
        if (/[A-Za-z_$\u0080-\uFFFF]/.test(c)) {
            const start = i;
            while (i < n && /[A-Za-z0-9_$\u0080-\uFFFF]/.test(sql[i]))
                i += 1;
            const raw = sql.slice(start, i);
            push('word', start, i, raw, raw, line);
            continue;
        }
        if (PUNCT.has(c)) {
            push('punct', i, i + 1, c, c, line);
            i += 1;
            continue;
        }
        // Unknown byte: keep it as a token so offsets stay honest.
        push('punct', i, i + 1, c, c, line);
        i += 1;
    }
    return tokens;
}
/** Split a migration file into statements on top-level semicolons. */
function splitStatements(sql) {
    const all = tokenize(sql);
    const out = [];
    let current = [];
    const flush = () => {
        if (current.length === 0)
            return;
        const first = current[0];
        const last = current[current.length - 1];
        out.push({ text: sql.slice(first.start, last.end), tokens: current, line: first.line, source: sql });
        current = [];
    };
    for (const t of all) {
        if (t.type === 'punct' && t.value === ';') {
            flush();
            continue;
        }
        current.push(t);
    }
    flush();
    // A DELIMITER line means the file contains stored programs; drop the line so
    // it does not look like SQL, and let the statement itself be reported as
    // unsupported rather than misread.
    return out.filter((s) => !(s.tokens[0]?.upper === 'DELIMITER'));
}
function parseTableRef(tokens, i) {
    if (i >= tokens.length)
        return null;
    const first = tokens[i];
    if (first.type !== 'word' && first.type !== 'ident')
        return null;
    let schema;
    let name = first.value;
    let raw = first.text;
    let j = i + 1;
    if (tokens[j]?.type === 'punct' && tokens[j].value === '.') {
        const second = tokens[j + 1];
        if (!second || (second.type !== 'word' && second.type !== 'ident'))
            return null;
        schema = name;
        name = second.value;
        raw = `${raw}.${second.text}`;
        j += 2;
    }
    return { ref: { schema, name, raw }, next: j };
}
const TYPE_SYNONYMS = {
    INTEGER: 'int',
    INT: 'int',
    TINYINT: 'tinyint',
    SMALLINT: 'smallint',
    MEDIUMINT: 'mediumint',
    BIGINT: 'bigint',
    DECIMAL: 'decimal',
    DEC: 'decimal',
    NUMERIC: 'decimal',
    FIXED: 'decimal',
    FLOAT: 'float',
    DOUBLE: 'double',
    REAL: 'double',
    BIT: 'bit',
    BOOL: 'tinyint',
    BOOLEAN: 'tinyint',
    SERIAL: 'bigint',
    DATE: 'date',
    DATETIME: 'datetime',
    TIMESTAMP: 'timestamp',
    TIME: 'time',
    YEAR: 'year',
    CHAR: 'char',
    NCHAR: 'char',
    VARCHAR: 'varchar',
    NVARCHAR: 'varchar',
    BINARY: 'binary',
    VARBINARY: 'varbinary',
    TINYBLOB: 'tinyblob',
    BLOB: 'blob',
    MEDIUMBLOB: 'mediumblob',
    LONGBLOB: 'longblob',
    TINYTEXT: 'tinytext',
    TEXT: 'text',
    MEDIUMTEXT: 'mediumtext',
    LONGTEXT: 'longtext',
    ENUM: 'enum',
    SET: 'set',
    JSON: 'json',
    GEOMETRY: 'geometry',
    POINT: 'point',
    LINESTRING: 'linestring',
    POLYGON: 'polygon',
    MULTIPOINT: 'multipoint',
    MULTILINESTRING: 'multilinestring',
    MULTIPOLYGON: 'multipolygon',
    GEOMETRYCOLLECTION: 'geometrycollection',
    VECTOR: 'vector',
};
const STRING_TYPES = new Set(['char', 'varchar', 'binary', 'varbinary', 'tinytext', 'text', 'mediumtext', 'longtext', 'enum', 'set']);
function isStringType(baseType) {
    return STRING_TYPES.has(baseType);
}
const COLUMN_ATTRIBUTE_KEYWORDS = new Set([
    'NOT', 'NULL', 'DEFAULT', 'AUTO_INCREMENT', 'UNIQUE', 'PRIMARY', 'KEY', 'COMMENT', 'COLLATE',
    'CHARACTER', 'CHARSET', 'ON', 'GENERATED', 'AS', 'VIRTUAL', 'STORED', 'SRID', 'CHECK',
    'REFERENCES', 'INVISIBLE', 'VISIBLE', 'COLUMN_FORMAT', 'STORAGE', 'FIRST', 'AFTER', 'CONSTRAINT',
    'ENGINE_ATTRIBUTE', 'SECONDARY_ENGINE_ATTRIBUTE',
]);
function collectParenGroup(tokens, i) {
    if (tokens[i]?.type !== 'punct' || tokens[i].value !== '(')
        return null;
    let depth = 0;
    const start = i;
    const inner = [];
    for (let j = i; j < tokens.length; j += 1) {
        const t = tokens[j];
        if (t.type === 'punct' && t.value === '(') {
            depth += 1;
            if (depth === 1)
                continue;
        }
        if (t.type === 'punct' && t.value === ')') {
            depth -= 1;
            if (depth === 0) {
                return { text: tokens.slice(start, j + 1).map((x) => x.text).join(' '), inner, next: j + 1 };
            }
        }
        inner.push(t);
    }
    return null;
}
/** Parse a column definition starting at the column name. */
function parseColumnDef(tokens, i) {
    const nameTok = tokens[i];
    if (!nameTok || (nameTok.type !== 'word' && nameTok.type !== 'ident'))
        return null;
    let j = i + 1;
    // Type name, possibly two words (DOUBLE PRECISION, NATIONAL VARCHAR, LONG VARCHAR).
    let typeWord = '';
    const t0 = tokens[j];
    if (!t0 || t0.type !== 'word')
        return null;
    const first = t0.upper;
    if ((first === 'DOUBLE' || first === 'NATIONAL' || first === 'LONG' || first === 'CHARACTER') && tokens[j + 1]?.type === 'word') {
        typeWord = `${first} ${tokens[j + 1].upper}`;
        j += 2;
    }
    else {
        typeWord = first;
        j += 1;
    }
    let args = [];
    if (tokens[j]?.type === 'punct' && tokens[j].value === '(') {
        const group = collectParenGroup(tokens, j);
        if (group) {
            args = splitTopLevel(group.inner, ',').map((part) => part.map((t) => t.text).join(' '));
            j = group.next;
        }
    }
    const baseType = TYPE_SYNONYMS[typeWord.split(' ').pop()] ?? typeWord.toLowerCase();
    const typeText = `${typeWord}${args.length ? `(${args.join(',')})` : ''}`;
    const def = {
        name: nameTok.value,
        baseType,
        typeText,
        args,
        unsigned: false,
        hasDefault: false,
        autoIncrement: false,
        unique: false,
        primaryKey: false,
        raw: '',
    };
    while (j < tokens.length) {
        const t = tokens[j];
        const u = t.upper;
        if (u === 'UNSIGNED') {
            def.unsigned = true;
            j += 1;
            continue;
        }
        if (u === 'ZEROFILL') {
            j += 1;
            continue;
        }
        if (u === 'SIGNED') {
            j += 1;
            continue;
        }
        if (u === 'NOT' && tokens[j + 1]?.upper === 'NULL') {
            def.nullable = false;
            j += 2;
            continue;
        }
        if (u === 'NULL') {
            def.nullable = true;
            j += 1;
            continue;
        }
        if (u === 'DEFAULT') {
            const parsed = parseDefaultValue(tokens, j + 1);
            def.hasDefault = true;
            def.defaultValue = parsed.text;
            j = parsed.next;
            continue;
        }
        if (u === 'AUTO_INCREMENT') {
            def.autoIncrement = true;
            j += 1;
            continue;
        }
        if (u === 'UNIQUE') {
            def.unique = true;
            j += tokens[j + 1]?.upper === 'KEY' ? 2 : 1;
            continue;
        }
        if (u === 'PRIMARY' && tokens[j + 1]?.upper === 'KEY') {
            def.primaryKey = true;
            j += 2;
            continue;
        }
        if (u === 'KEY') {
            j += 1;
            continue;
        }
        if (u === 'COMMENT') {
            j += 2;
            continue;
        }
        if (u === 'COLLATE') {
            j += 2;
            continue;
        }
        if (u === 'CHARACTER' && tokens[j + 1]?.upper === 'SET') {
            def.charset = tokens[j + 2]?.value;
            j += 3;
            continue;
        }
        if (u === 'CHARSET') {
            def.charset = tokens[j + 1]?.value;
            j += 2;
            continue;
        }
        if (u === 'ON' && tokens[j + 1]?.upper === 'UPDATE') {
            const parsed = parseDefaultValue(tokens, j + 2);
            j = parsed.next;
            continue;
        }
        if (u === 'GENERATED' && tokens[j + 1]?.upper === 'ALWAYS') {
            const asIdx = j + 2;
            if (tokens[asIdx]?.upper === 'AS') {
                const group = collectParenGroup(tokens, asIdx + 1);
                if (group) {
                    let k = group.next;
                    let stored = false;
                    if (tokens[k]?.upper === 'STORED') {
                        stored = true;
                        k += 1;
                    }
                    else if (tokens[k]?.upper === 'VIRTUAL') {
                        k += 1;
                    }
                    def.generated = { stored, expr: group.text };
                    j = k;
                    continue;
                }
            }
            j += 1;
            continue;
        }
        if (u === 'AS') {
            const group = collectParenGroup(tokens, j + 1);
            if (group) {
                let k = group.next;
                let stored = false;
                if (tokens[k]?.upper === 'STORED') {
                    stored = true;
                    k += 1;
                }
                else if (tokens[k]?.upper === 'VIRTUAL') {
                    k += 1;
                }
                def.generated = { stored, expr: group.text };
                j = k;
                continue;
            }
            j += 1;
            continue;
        }
        if (u === 'VIRTUAL') {
            j += 1;
            continue;
        }
        if (u === 'STORED') {
            j += 1;
            continue;
        }
        if (u === 'SRID') {
            j += 2;
            continue;
        }
        if (u === 'CHECK') {
            const group = collectParenGroup(tokens, j + 1);
            j = group ? group.next : j + 1;
            if (tokens[j]?.upper === 'NOT' && tokens[j + 1]?.upper === 'ENFORCED')
                j += 2;
            else if (tokens[j]?.upper === 'ENFORCED')
                j += 1;
            continue;
        }
        if (u === 'REFERENCES') {
            j += 1;
            continue;
        }
        if (u === 'INVISIBLE' || u === 'VISIBLE') {
            j += 1;
            continue;
        }
        if (u === 'COLUMN_FORMAT' || u === 'STORAGE') {
            j += 2;
            continue;
        }
        if (u === 'ENGINE_ATTRIBUTE' || u === 'SECONDARY_ENGINE_ATTRIBUTE') {
            j += 2;
            continue;
        }
        if (u === 'FIRST') {
            def.position = { kind: 'first' };
            j += 1;
            continue;
        }
        if (u === 'AFTER') {
            def.position = { kind: 'after', column: tokens[j + 1]?.value ?? '' };
            j += 2;
            continue;
        }
        if (COLUMN_ATTRIBUTE_KEYWORDS.has(u)) {
            j += 1;
            continue;
        }
        // Anything else inside a column definition: skip one token and keep going.
        j += 1;
    }
    def.raw = tokens.slice(i, j).map((t) => t.text).join(' ');
    return { def, next: j };
}
function parseDefaultValue(tokens, i) {
    const t = tokens[i];
    if (!t)
        return { text: '', next: i };
    if (t.type === 'punct' && t.value === '(') {
        const group = collectParenGroup(tokens, i);
        if (group)
            return { text: group.text, next: group.next };
        return { text: '(', next: i + 1 };
    }
    if (t.type === 'punct' && (t.value === '-' || t.value === '+')) {
        const num = tokens[i + 1];
        return { text: `${t.value}${num?.text ?? ''}`, next: i + 2 };
    }
    if (t.type === 'word') {
        let next = i + 1;
        let text = t.text;
        // CURRENT_TIMESTAMP(3), b'0', x'ff'
        if (tokens[next]?.type === 'punct' && tokens[next].value === '(') {
            const group = collectParenGroup(tokens, next);
            if (group) {
                text += group.text.replace(/\s+/g, '');
                next = group.next;
            }
        }
        else if (tokens[next]?.type === 'string' && /^[bx]$/i.test(t.value)) {
            text += tokens[next].text;
            next += 1;
        }
        return { text, next };
    }
    return { text: t.text, next: i + 1 };
}
function parseIndexColumns(tokens, i) {
    const group = collectParenGroup(tokens, i);
    if (!group)
        return { columns: [], next: i };
    const columns = [];
    for (const part of splitTopLevel(group.inner, ',')) {
        const words = [];
        for (const t of part) {
            if (t.type === 'punct' && t.value === '(')
                break;
            if (t.type === 'word' || t.type === 'ident')
                words.push(t.value);
            else if (t.type === 'string')
                words.push(t.value);
        }
        if (words.length)
            columns.push(words.join(' '));
    }
    return { columns, next: group.next };
}
function splitTopLevel(tokens, sep) {
    const out = [];
    let current = [];
    let depth = 0;
    for (const t of tokens) {
        if (t.type === 'punct' && t.value === '(')
            depth += 1;
        if (t.type === 'punct' && t.value === ')')
            depth -= 1;
        if (depth === 0 && t.type === 'punct' && t.value === sep) {
            out.push(current);
            current = [];
            continue;
        }
        current.push(t);
    }
    if (current.length)
        out.push(current);
    return out.filter((c) => c.length > 0);
}
function isKeyword(t, word) {
    return !!t && t.type === 'word' && t.upper === word;
}
function parseAlterClause(tokens) {
    const first = tokens[0];
    const u = first?.upper ?? '';
    let i = 1;
    if (u === 'ADD') {
        const t = tokens[i];
        if (!t)
            return { kind: 'unknown', text: 'ADD' };
        if (t.upper === 'COLUMN') {
            const parsed = parseColumnDef(tokens, i + 1);
            return parsed ? { kind: 'add_column', column: parsed.def } : { kind: 'unknown', text: 'ADD COLUMN' };
        }
        if (t.upper === 'INDEX' || t.upper === 'KEY') {
            let name;
            let j = i + 1;
            if (tokens[j] && tokens[j].type !== 'punct') {
                name = tokens[j].value;
                j += 1;
            }
            const cols = parseIndexColumns(tokens, j);
            return { kind: 'add_index', index: { name, kind: 'index', columns: cols.columns } };
        }
        if (t.upper === 'UNIQUE') {
            let j = i + 1;
            if (tokens[j]?.upper === 'INDEX' || tokens[j]?.upper === 'KEY')
                j += 1;
            let name;
            if (tokens[j] && tokens[j].type !== 'punct') {
                name = tokens[j].value;
                j += 1;
            }
            const cols = parseIndexColumns(tokens, j);
            return { kind: 'add_index', index: { name, kind: 'unique', columns: cols.columns } };
        }
        if (t.upper === 'FULLTEXT' || t.upper === 'SPATIAL') {
            const kind = t.upper === 'FULLTEXT' ? 'fulltext' : 'spatial';
            let j = i + 1;
            if (tokens[j]?.upper === 'INDEX' || tokens[j]?.upper === 'KEY')
                j += 1;
            let name;
            if (tokens[j] && tokens[j].type !== 'punct') {
                name = tokens[j].value;
                j += 1;
            }
            const cols = parseIndexColumns(tokens, j);
            return { kind: 'add_index', index: { name, kind, columns: cols.columns } };
        }
        if (t.upper === 'PRIMARY') {
            const cols = parseIndexColumns(tokens, i + 2);
            return { kind: 'add_index', index: { kind: 'primary', columns: cols.columns } };
        }
        if (t.upper === 'CONSTRAINT') {
            let j = i + 1;
            let name;
            if (tokens[j] && tokens[j].type === 'word' && !['PRIMARY', 'UNIQUE', 'FOREIGN', 'CHECK'].includes(tokens[j].upper)) {
                name = tokens[j].value;
                j += 1;
            }
            else if (tokens[j] && tokens[j].type === 'ident') {
                name = tokens[j].value;
                j += 1;
            }
            const k = tokens[j];
            if (k?.upper === 'PRIMARY') {
                const cols = parseIndexColumns(tokens, j + 2);
                return { kind: 'add_index', index: { name, kind: 'primary', columns: cols.columns } };
            }
            if (k?.upper === 'UNIQUE') {
                let m = j + 1;
                if (tokens[m]?.upper === 'INDEX' || tokens[m]?.upper === 'KEY')
                    m += 1;
                if (tokens[m] && tokens[m].type !== 'punct')
                    m += 1;
                const cols = parseIndexColumns(tokens, m);
                return { kind: 'add_index', index: { name, kind: 'unique', columns: cols.columns } };
            }
            if (k?.upper === 'FOREIGN') {
                const cols = parseIndexColumns(tokens, j + 3);
                let refTable = '';
                for (let m = j + 3; m < tokens.length; m += 1) {
                    if (tokens[m].upper === 'REFERENCES') {
                        refTable = tokens[m + 1]?.value ?? '';
                        break;
                    }
                }
                return { kind: 'add_foreign_key', name, columns: cols.columns, refTable };
            }
            if (k?.upper === 'CHECK')
                return { kind: 'add_check', name };
            return { kind: 'unknown', text: 'ADD CONSTRAINT' };
        }
        if (t.upper === 'FOREIGN') {
            const cols = parseIndexColumns(tokens, i + 3);
            let refTable = '';
            for (let m = i; m < tokens.length; m += 1) {
                if (tokens[m].upper === 'REFERENCES') {
                    refTable = tokens[m + 1]?.value ?? '';
                    break;
                }
            }
            return { kind: 'add_foreign_key', columns: cols.columns, refTable };
        }
        if (t.upper === 'CHECK')
            return { kind: 'add_check' };
        if (t.upper === 'PARTITION')
            return { kind: 'partition', action: 'add' };
        // ADD <column definition> without the COLUMN keyword
        const parsed = parseColumnDef(tokens, i);
        if (parsed)
            return { kind: 'add_column', column: parsed.def };
        return { kind: 'unknown', text: 'ADD' };
    }
    if (u === 'DROP') {
        const t = tokens[i];
        if (!t)
            return { kind: 'unknown', text: 'DROP' };
        if (t.upper === 'COLUMN')
            return { kind: 'drop_column', column: tokens[i + 1]?.value ?? '' };
        if (t.upper === 'INDEX' || t.upper === 'KEY')
            return { kind: 'drop_index', name: tokens[i + 1]?.value ?? '' };
        if (t.upper === 'PRIMARY')
            return { kind: 'drop_index', name: 'PRIMARY', primary: true };
        if (t.upper === 'FOREIGN')
            return { kind: 'drop_foreign_key', name: tokens[i + 2]?.value ?? '' };
        if (t.upper === 'CHECK' || t.upper === 'CONSTRAINT')
            return { kind: 'drop_check', name: tokens[i + 1]?.value ?? '' };
        if (t.upper === 'PARTITION')
            return { kind: 'partition', action: 'drop' };
        if (t.upper === 'DEFAULT')
            return { kind: 'alter_default', column: '', action: 'drop' };
        if (t.upper === 'TABLESPACE')
            return { kind: 'tablespace', action: 'discard' };
        return { kind: 'unknown', text: 'DROP' };
    }
    if (u === 'MODIFY') {
        const start = isKeyword(tokens[i], 'COLUMN') ? i + 1 : i;
        const parsed = parseColumnDef(tokens, start);
        return parsed ? { kind: 'modify_column', column: parsed.def } : { kind: 'unknown', text: 'MODIFY' };
    }
    if (u === 'CHANGE') {
        const start = isKeyword(tokens[i], 'COLUMN') ? i + 1 : i;
        const from = tokens[start]?.value ?? '';
        const parsed = parseColumnDef(tokens, start + 1);
        return parsed ? { kind: 'change_column', from, column: parsed.def } : { kind: 'unknown', text: 'CHANGE' };
    }
    if (u === 'RENAME') {
        const t = tokens[i];
        if (t?.upper === 'COLUMN') {
            const from = tokens[i + 1]?.value ?? '';
            let j = i + 2;
            if (tokens[j]?.upper === 'TO')
                j += 1;
            return { kind: 'rename_column', from, to: tokens[j]?.value ?? '' };
        }
        if (t?.upper === 'INDEX' || t?.upper === 'KEY') {
            const from = tokens[i + 1]?.value ?? '';
            let j = i + 2;
            if (tokens[j]?.upper === 'TO')
                j += 1;
            return { kind: 'rename_index', from, to: tokens[j]?.value ?? '' };
        }
        let j = i;
        if (tokens[j]?.upper === 'TO' || tokens[j]?.upper === 'AS')
            j += 1;
        const ref = parseTableRef(tokens, j);
        return ref ? { kind: 'rename_table', to: ref.ref } : { kind: 'unknown', text: 'RENAME' };
    }
    if (u === 'ALTER') {
        let j = i;
        if (isKeyword(tokens[j], 'COLUMN'))
            j += 1;
        const column = tokens[j]?.value ?? '';
        if (tokens[j + 1]?.upper === 'SET' && tokens[j + 2]?.upper === 'DEFAULT') {
            const parsed = parseDefaultValue(tokens, j + 3);
            return { kind: 'alter_default', column, action: 'set', value: parsed.text };
        }
        if (tokens[j + 1]?.upper === 'DROP' && tokens[j + 2]?.upper === 'DEFAULT') {
            return { kind: 'alter_default', column, action: 'drop' };
        }
        if (tokens[j + 1]?.upper === 'SET' && tokens[j + 2]?.upper === 'VISIBLE') {
            return { kind: 'index_visibility', index: column, visible: true };
        }
        if (tokens[j + 1]?.upper === 'SET' && tokens[j + 2]?.upper === 'INVISIBLE') {
            return { kind: 'index_visibility', index: column, visible: false };
        }
        return { kind: 'unknown', text: 'ALTER' };
    }
    if (u === 'AUTO_INCREMENT') {
        let j = i;
        if (tokens[j]?.type === 'punct' && tokens[j].value === '=')
            j += 1;
        return { kind: 'auto_increment', value: tokens[j]?.text ?? '' };
    }
    if (u === 'ALGORITHM') {
        let j = i;
        if (tokens[j]?.type === 'punct' && tokens[j].value === '=')
            j += 1;
        return { kind: 'algorithm', value: (tokens[j]?.value ?? '').toUpperCase() };
    }
    if (u === 'LOCK') {
        let j = i;
        if (tokens[j]?.type === 'punct' && tokens[j].value === '=')
            j += 1;
        return { kind: 'lock', value: (tokens[j]?.value ?? '').toUpperCase() };
    }
    if (u === 'ROW_FORMAT') {
        let j = i;
        if (tokens[j]?.type === 'punct' && tokens[j].value === '=')
            j += 1;
        return { kind: 'row_format', value: (tokens[j]?.value ?? '').toUpperCase() };
    }
    if (u === 'KEY_BLOCK_SIZE') {
        let j = i;
        if (tokens[j]?.type === 'punct' && tokens[j].value === '=')
            j += 1;
        return { kind: 'key_block_size', value: tokens[j]?.text ?? '' };
    }
    if (u === 'ENGINE') {
        let j = i;
        if (tokens[j]?.type === 'punct' && tokens[j].value === '=')
            j += 1;
        return { kind: 'engine', value: (tokens[j]?.value ?? '').toUpperCase() };
    }
    if (u === 'FORCE')
        return { kind: 'force' };
    if (u === 'CONVERT') {
        // CONVERT TO CHARACTER SET x [COLLATE y]
        for (let j = i; j < tokens.length - 2; j += 1) {
            if (tokens[j].upper === 'CHARACTER' && tokens[j + 1].upper === 'SET') {
                return { kind: 'convert_charset', charset: tokens[j + 2]?.value ?? '' };
            }
            if (tokens[j].upper === 'CHARSET') {
                return { kind: 'convert_charset', charset: tokens[j + 1]?.value ?? '' };
            }
        }
        return { kind: 'convert_charset', charset: '' };
    }
    if (u === 'DEFAULT' && tokens[i]?.upper === 'CHARACTER') {
        return { kind: 'charset', charset: tokens[i + 2]?.value ?? '' };
    }
    if (u === 'CHARACTER' && tokens[i]?.upper === 'SET') {
        return { kind: 'charset', charset: tokens[i + 1]?.value ?? '' };
    }
    if (u === 'CHARSET') {
        let j = i;
        if (tokens[j]?.type === 'punct' && tokens[j].value === '=')
            j += 1;
        return { kind: 'charset', charset: tokens[j]?.value ?? '' };
    }
    if (u === 'ORDER')
        return { kind: 'order_by' };
    if (u === 'PARTITION')
        return { kind: 'partition', action: 'reorganize' };
    if (u === 'DISCARD' || u === 'IMPORT')
        return { kind: 'tablespace', action: u.toLowerCase() };
    if (u === 'STATS_PERSISTENT' || u === 'STATS_AUTO_RECALC' || u === 'STATS_SAMPLE_PAGES')
        return { kind: 'stats' };
    if (u === 'ENABLE' || u === 'DISABLE')
        return { kind: 'stats' };
    return { kind: 'unknown', text: tokens.map((t) => t.text).join(' ') };
}
function parseAlterTable(tokens, raw, line, source = '') {
    // ALTER [ONLINE|OFFLINE] [IGNORE] TABLE tbl ...
    let i = 1;
    while (tokens[i] && ['ONLINE', 'OFFLINE', 'IGNORE'].includes(tokens[i].upper))
        i += 1;
    if (!isKeyword(tokens[i], 'TABLE'))
        return null;
    const ref = parseTableRef(tokens, i + 1);
    if (!ref)
        return null;
    const rest = tokens.slice(ref.next);
    const groups = splitTopLevel(rest, ',');
    const clauses = [];
    let algorithm;
    let lock;
    for (const group of groups) {
        const op = parseAlterClause(group);
        const rawClause = source
            ? source.slice(group[0].start, group[group.length - 1].end)
            : group.map((t) => t.text).join(' ');
        if (op.kind === 'algorithm')
            algorithm = op.value;
        else if (op.kind === 'lock')
            lock = op.value;
        clauses.push({ raw: rawClause, op });
    }
    return { type: 'alter_table', raw, line, table: ref.ref, clauses, algorithm, lock };
}
