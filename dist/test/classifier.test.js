"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = __importDefault(require("node:test"));
const classify_1 = require("../src/classify");
const parse_1 = require("../src/parse");
const statements_1 = require("../src/statements");
const helpers_1 = require("./helpers");
const users = (0, helpers_1.table)([
    (0, helpers_1.column)({ name: 'id', baseType: 'int', typeText: 'int', nullable: false, autoIncrement: true }),
    (0, helpers_1.column)({ name: 'email', baseType: 'varchar', typeText: 'varchar(255)', maxChars: 255, charset: 'utf8mb4', nullable: false }),
    (0, helpers_1.column)({ name: 'name', baseType: 'varchar', typeText: 'varchar(100)', maxChars: 100, charset: 'utf8mb4', nullable: false }),
    (0, helpers_1.column)({ name: 'short', baseType: 'varchar', typeText: 'varchar(50)', maxChars: 50, charset: 'utf8mb4' }),
    (0, helpers_1.column)({ name: 'status', baseType: 'tinyint', typeText: 'tinyint' }),
    (0, helpers_1.column)({ name: 'created_at', baseType: 'datetime', typeText: 'datetime' }),
    (0, helpers_1.column)({ name: 'kind', baseType: 'enum', typeText: "enum('a','b')" }),
]);
function alter(sql, version, live = users, fk = true) {
    const stmt = (0, helpers_1.parse)(sql);
    strict_1.default.equal(stmt.type, 'alter_table', `expected an ALTER TABLE: ${sql}`);
    const result = (0, classify_1.classifyAlter)(stmt, (0, helpers_1.ctx)(version, live, fk));
    return { support: result.support, willFail: result.willFail };
}
function op(o, version, live = users, fk = true) {
    return (0, classify_1.classifyOp)(o, (0, helpers_1.ctx)(version, live, fk));
}
(0, node_test_1.default)('adding a column is instant on 8.0.12+', () => {
    const r = alter('ALTER TABLE users ADD COLUMN verified TINYINT(1) NOT NULL DEFAULT 0', '8.0.40');
    strict_1.default.equal(r.support.algorithm, 'INSTANT');
    strict_1.default.equal(r.support.metadataOnly, true);
    strict_1.default.equal(r.support.blocksWrites, false);
    strict_1.default.equal(r.support.suggestedClause, 'ALGORITHM=INSTANT');
});
(0, node_test_1.default)('adding a column with a default rebuilds the table before 8.0.12', () => {
    for (const version of ['5.7.44', '5.6.51', '8.0.11']) {
        const r = alter('ALTER TABLE users ADD COLUMN verified TINYINT(1) NOT NULL DEFAULT 0', version);
        strict_1.default.equal(r.support.algorithm, 'INPLACE', version);
        strict_1.default.equal(r.support.rebuilds, true, version);
        strict_1.default.equal(r.support.blocksWrites, false, version);
        strict_1.default.match(r.support.reason, /INSTANT does not exist|rebuilds/, version);
    }
});
(0, node_test_1.default)('adding a column in the middle is instant only from 8.0.29', () => {
    const before = alter('ALTER TABLE users ADD COLUMN x INT FIRST', '8.0.28');
    strict_1.default.equal(before.support.algorithm, 'INPLACE');
    strict_1.default.equal(before.support.rebuilds, true);
    const after = alter('ALTER TABLE users ADD COLUMN x INT FIRST', '8.0.29');
    strict_1.default.equal(after.support.algorithm, 'INSTANT');
});
(0, node_test_1.default)('INSTANT is refused on a table with a FULLTEXT index', () => {
    const withFulltext = { ...users, hasFulltext: true };
    const r = alter('ALTER TABLE users ADD COLUMN x INT', '8.0.40', withFulltext);
    strict_1.default.equal(r.support.algorithm, 'INPLACE');
    strict_1.default.equal(r.support.rebuilds, true);
    strict_1.default.match(r.support.reason, /FULLTEXT/);
});
(0, node_test_1.default)('changing a column type is a copy and blocks writes', () => {
    const r = alter('ALTER TABLE users MODIFY COLUMN id BIGINT NOT NULL', '8.0.40');
    strict_1.default.equal(r.support.algorithm, 'COPY');
    strict_1.default.equal(r.support.rebuilds, true);
    strict_1.default.equal(r.support.blocksWrites, true);
    strict_1.default.equal(r.support.suggestedClause, 'ALGORITHM=COPY');
});
(0, node_test_1.default)('widening a VARCHAR inside the same length-byte class is metadata only', () => {
    const r = alter('ALTER TABLE users MODIFY COLUMN email VARCHAR(300) NOT NULL', '8.0.40');
    strict_1.default.equal(r.support.algorithm, 'INPLACE');
    strict_1.default.equal(r.support.rebuilds, false);
    strict_1.default.equal(r.support.metadataOnly, true);
});
(0, node_test_1.default)('widening a VARCHAR across the 255-byte boundary forces a copy', () => {
    // varchar(50) in utf8mb4 is 200 bytes (1 length byte); varchar(100) is 400 bytes (2 length bytes).
    const r = alter('ALTER TABLE users MODIFY COLUMN short VARCHAR(100)', '8.0.40');
    strict_1.default.equal(r.support.algorithm, 'COPY');
    strict_1.default.equal(r.support.blocksWrites, true);
});
(0, node_test_1.default)('shrinking a VARCHAR forces a copy and warns about truncation', () => {
    const r = alter('ALTER TABLE users MODIFY COLUMN email VARCHAR(100) NOT NULL', '8.0.40');
    strict_1.default.equal(r.support.algorithm, 'COPY');
    strict_1.default.ok(r.support.dataLoss);
});
(0, node_test_1.default)('changing only nullability rebuilds but keeps writes open', () => {
    const r = alter('ALTER TABLE users MODIFY COLUMN status TINYINT NOT NULL', '8.0.40');
    strict_1.default.equal(r.support.algorithm, 'INPLACE');
    strict_1.default.equal(r.support.rebuilds, true);
    strict_1.default.equal(r.support.blocksWrites, false);
});
(0, node_test_1.default)('re-stating the same definition changes nothing', () => {
    const r = alter('ALTER TABLE users MODIFY COLUMN status TINYINT', '8.0.40');
    strict_1.default.equal(r.support.metadataOnly, true);
    strict_1.default.equal(r.support.rebuilds, false);
});
(0, node_test_1.default)('changing only a DEFAULT is instant', () => {
    const r = alter('ALTER TABLE users ALTER COLUMN status SET DEFAULT 2', '8.0.40');
    strict_1.default.equal(r.support.algorithm, 'INSTANT');
});
(0, node_test_1.default)('dropping a column is instant from 8.0.29 and always destroys data', () => {
    const before = alter('ALTER TABLE users DROP COLUMN name', '8.0.28');
    strict_1.default.equal(before.support.algorithm, 'INPLACE');
    strict_1.default.equal(before.support.rebuilds, true);
    strict_1.default.ok(before.support.dataLoss);
    const after = alter('ALTER TABLE users DROP COLUMN name', '8.0.29');
    strict_1.default.equal(after.support.algorithm, 'INSTANT');
    strict_1.default.ok(after.support.dataLoss);
});
(0, node_test_1.default)('a secondary index is built online but reads the table', () => {
    const s = op({ kind: 'add_index', index: { kind: 'index', name: 'idx', columns: ['status'] } }, '8.0.40');
    strict_1.default.equal(s.algorithm, 'INPLACE');
    strict_1.default.equal(s.rebuilds, false);
    strict_1.default.equal(s.blocksWrites, false);
    strict_1.default.equal(s.scansTable, true);
    strict_1.default.equal(s.suggestedClause, 'ALGORITHM=INPLACE, LOCK=NONE');
});
(0, node_test_1.default)('a FULLTEXT index needs LOCK=SHARED, which stops writes', () => {
    const s = op({ kind: 'add_index', index: { kind: 'fulltext', columns: ['name'] } }, '8.0.40');
    strict_1.default.equal(s.blocksWrites, true);
    strict_1.default.equal(s.suggestedClause, 'ALGORITHM=INPLACE, LOCK=SHARED');
});
(0, node_test_1.default)('adding a primary key rebuilds, dropping one copies', () => {
    const add = op({ kind: 'add_index', index: { kind: 'primary', columns: ['id'] } }, '8.0.40');
    strict_1.default.equal(add.rebuilds, true);
    strict_1.default.equal(add.blocksWrites, false);
    const drop = op({ kind: 'drop_index', name: 'PRIMARY', primary: true }, '8.0.40');
    strict_1.default.equal(drop.algorithm, 'COPY');
});
(0, node_test_1.default)('dropping and adding a primary key in one statement stays in place', () => {
    const r = alter('ALTER TABLE users DROP PRIMARY KEY, ADD PRIMARY KEY (email)', '8.0.40');
    strict_1.default.equal(r.support.algorithm, 'INPLACE');
    strict_1.default.equal(r.support.rebuilds, true);
});
(0, node_test_1.default)('a foreign key cannot be added online while foreign_key_checks is on', () => {
    const on = op({ kind: 'add_foreign_key', columns: ['status'], refTable: 'x' }, '8.0.40', users, true);
    strict_1.default.equal(on.algorithm, 'COPY');
    strict_1.default.match(on.reason, /foreign_key_checks/);
    const off = op({ kind: 'add_foreign_key', columns: ['status'], refTable: 'x' }, '8.0.40', users, false);
    strict_1.default.equal(off.algorithm, 'INPLACE');
    strict_1.default.equal(off.rebuilds, false);
});
(0, node_test_1.default)('renaming a table is metadata only on 8.0 and in place on 5.7', () => {
    strict_1.default.equal(alter('ALTER TABLE users RENAME TO users_old', '8.0.40').support.algorithm, 'INSTANT');
    const old = alter('ALTER TABLE users RENAME TO users_old', '5.7.44');
    strict_1.default.equal(old.support.algorithm, 'INPLACE');
    strict_1.default.equal(old.support.rebuilds, false);
});
(0, node_test_1.default)('renaming a column is instant from 8.0.28', () => {
    strict_1.default.equal(alter('ALTER TABLE users RENAME COLUMN name TO full_name', '8.0.28').support.algorithm, 'INSTANT');
    strict_1.default.equal(alter('ALTER TABLE users RENAME COLUMN name TO full_name', '8.0.27').support.algorithm, 'INPLACE');
});
(0, node_test_1.default)('CHANGE that keeps the type is a rename, CHANGE that alters it is a copy', () => {
    const rename = alter('ALTER TABLE users CHANGE COLUMN name full_name VARCHAR(100) NOT NULL', '8.0.40');
    strict_1.default.equal(rename.support.algorithm, 'INSTANT');
    const retype = alter('ALTER TABLE users CHANGE COLUMN name full_name TEXT NOT NULL', '8.0.40');
    strict_1.default.equal(retype.support.algorithm, 'COPY');
});
(0, node_test_1.default)('adding an ENUM member at the end is instant, in the middle is a copy', () => {
    const append = alter("ALTER TABLE users MODIFY COLUMN kind ENUM('a','b','c')", '8.0.40');
    strict_1.default.equal(append.support.algorithm, 'INSTANT');
    const insert = alter("ALTER TABLE users MODIFY COLUMN kind ENUM('z','a','b')", '8.0.40');
    strict_1.default.equal(insert.support.algorithm, 'COPY');
});
(0, node_test_1.default)('an AUTO_INCREMENT column or a STORED generated column cannot be added instantly', () => {
    const auto = alter('ALTER TABLE users ADD COLUMN seq INT AUTO_INCREMENT UNIQUE', '8.0.40');
    strict_1.default.equal(auto.support.blocksWrites, true);
    strict_1.default.equal(auto.support.suggestedClause, 'ALGORITHM=INPLACE, LOCK=SHARED');
    const stored = alter('ALTER TABLE users ADD COLUMN total INT GENERATED ALWAYS AS (status + 1) STORED', '8.0.40');
    strict_1.default.equal(stored.support.algorithm, 'COPY');
});
(0, node_test_1.default)('a virtual generated column can be added instantly', () => {
    const s = alter('ALTER TABLE users ADD COLUMN v INT GENERATED ALWAYS AS (status + 1) VIRTUAL', '8.0.40');
    strict_1.default.equal(s.support.algorithm, 'INSTANT');
});
(0, node_test_1.default)('CONVERT TO CHARACTER SET blocks writes', () => {
    const r = alter('ALTER TABLE users CONVERT TO CHARACTER SET latin1', '8.0.40');
    strict_1.default.equal(r.support.rebuilds, true);
    strict_1.default.equal(r.support.blocksWrites, true);
});
(0, node_test_1.default)('ORDER BY rewrites the table', () => {
    const r = alter('ALTER TABLE users ORDER BY email', '8.0.40');
    strict_1.default.equal(r.support.algorithm, 'COPY');
});
(0, node_test_1.default)('mixing an instant clause with a rebuilding one loses INSTANT', () => {
    const r = alter('ALTER TABLE users ADD COLUMN x INT, ADD INDEX idx_x (x)', '8.0.40');
    strict_1.default.equal(r.support.algorithm, 'INPLACE');
    strict_1.default.ok(r.support.notes.some((n) => /one algorithm to the whole statement/.test(n)));
});
(0, node_test_1.default)('ALGORITHM=INSTANT with LOCK=NONE is rejected by MySQL, and mguard says so', () => {
    const r = alter('ALTER TABLE users ADD COLUMN x INT, ALGORITHM=INSTANT, LOCK=NONE', '8.0.40');
    strict_1.default.equal(r.willFail?.code, '1221');
});
(0, node_test_1.default)('ALGORITHM=INSTANT on a type change is rejected by MySQL', () => {
    const r = alter('ALTER TABLE users MODIFY COLUMN id BIGINT, ALGORITHM=INSTANT', '8.0.40');
    strict_1.default.equal(r.willFail?.code, '1846');
});
(0, node_test_1.default)('LOCK=NONE on an operation that needs to block writes is rejected', () => {
    const r = alter('ALTER TABLE users ADD FULLTEXT INDEX ft (name), LOCK=NONE', '8.0.40');
    strict_1.default.equal(r.willFail?.code, '1846');
});
(0, node_test_1.default)('asking for COPY when INSTANT would do is flagged as slow, not as a failure', () => {
    const r = alter('ALTER TABLE users ADD COLUMN x INT, ALGORITHM=COPY', '8.0.40');
    strict_1.default.equal(r.willFail, undefined);
    strict_1.default.equal(r.support.algorithm, 'COPY');
    strict_1.default.equal(r.support.blocksWrites, true);
    strict_1.default.ok(r.support.notes.some((n) => /forces the slow path/.test(n)));
});
(0, node_test_1.default)('a statement against an unknown column is judged conservatively', () => {
    const r = alter('ALTER TABLE users MODIFY COLUMN ghost BIGINT', '8.0.40');
    strict_1.default.equal(r.support.algorithm, 'COPY');
});
(0, node_test_1.default)('a statement against a table mguard cannot see is still classified', () => {
    const r = alter('ALTER TABLE users ADD COLUMN x INT', '8.0.40', null);
    strict_1.default.equal(r.support.algorithm, 'INSTANT');
});
(0, node_test_1.default)('an unrecognised clause is never assumed safe', () => {
    const stmt = (0, helpers_1.parse)('ALTER TABLE users DISCARD TABLESPACE');
    const r = (0, classify_1.classifyAlter)(stmt, (0, helpers_1.ctx)('8.0.40', users));
    strict_1.default.equal(r.support.blocksReads, true);
});
(0, node_test_1.default)('statements inside a file split on top-level semicolons only', () => {
    const sql = [
        "-- a comment with a ; inside",
        "ALTER TABLE users ADD COLUMN a VARCHAR(10) DEFAULT 'x;y';",
        "/* block ; comment */",
        'ALTER TABLE users ADD INDEX idx_a (a);',
    ].join('\n');
    const statements = (0, parse_1.splitStatements)(sql).map(statements_1.parseStatement);
    strict_1.default.equal(statements.length, 2);
    strict_1.default.equal(statements[0].type, 'alter_table');
    strict_1.default.equal(statements[1].type, 'alter_table');
});
(0, node_test_1.default)('backticked, schema-qualified and multi-line statements parse', () => {
    const stmt = (0, helpers_1.parse)('ALTER TABLE `shop`.`users`\n  ADD COLUMN `a` INT,\n  DROP COLUMN `name`');
    strict_1.default.equal(stmt.table.schema, 'shop');
    strict_1.default.equal(stmt.table.name, 'users');
    strict_1.default.equal(stmt.clauses.length, 2);
    strict_1.default.equal(stmt.clauses[0].op.kind, 'add_column');
    strict_1.default.equal(stmt.clauses[1].op.kind, 'drop_column');
});
(0, node_test_1.default)('CREATE INDEX and DROP INDEX parse into index operations', () => {
    const create = (0, statements_1.parseStatement)((0, parse_1.splitStatements)('CREATE UNIQUE INDEX u ON users (email(20))')[0]);
    strict_1.default.equal(create.type, 'create_index');
    if (create.type === 'create_index') {
        strict_1.default.equal(create.index.kind, 'unique');
        strict_1.default.equal(create.index.name, 'u');
    }
    const drop = (0, statements_1.parseStatement)((0, parse_1.splitStatements)('DROP INDEX u ON users')[0]);
    strict_1.default.equal(drop.type, 'drop_index');
});
(0, node_test_1.default)('RENAME TABLE with several pairs parses', () => {
    const stmt = (0, statements_1.parseStatement)((0, parse_1.splitStatements)('RENAME TABLE a TO b, c TO d')[0]);
    strict_1.default.equal(stmt.type, 'rename_table');
    if (stmt.type === 'rename_table')
        strict_1.default.equal(stmt.pairs.length, 2);
});
