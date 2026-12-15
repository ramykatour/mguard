import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyAlter, classifyOp } from '../src/classify';
import { AlterStatement, Op, splitStatements } from '../src/parse';
import { parseStatement } from '../src/statements';
import { Support, TableModel } from '../src/types';
import { column, ctx, parse, table } from './helpers';

const users: TableModel = table([
  column({ name: 'id', baseType: 'int', typeText: 'int', nullable: false, autoIncrement: true }),
  column({ name: 'email', baseType: 'varchar', typeText: 'varchar(255)', maxChars: 255, charset: 'utf8mb4', nullable: false }),
  column({ name: 'name', baseType: 'varchar', typeText: 'varchar(100)', maxChars: 100, charset: 'utf8mb4', nullable: false }),
  column({ name: 'short', baseType: 'varchar', typeText: 'varchar(50)', maxChars: 50, charset: 'utf8mb4' }),
  column({ name: 'status', baseType: 'tinyint', typeText: 'tinyint' }),
  column({ name: 'created_at', baseType: 'datetime', typeText: 'datetime' }),
  column({ name: 'kind', baseType: 'enum', typeText: "enum('a','b')" }),
]);

function alter(sql: string, version: string, live: TableModel | null = users, fk = true): { support: Support; willFail?: { code: string; message: string } } {
  const stmt = parse(sql) as AlterStatement;
  assert.equal(stmt.type, 'alter_table', `expected an ALTER TABLE: ${sql}`);
  const result = classifyAlter(stmt, ctx(version, live, fk));
  return { support: result.support, willFail: result.willFail };
}

function op(o: Op, version: string, live: TableModel | null = users, fk = true): Support {
  return classifyOp(o, ctx(version, live, fk));
}

test('adding a column is instant on 8.0.12+', () => {
  const r = alter('ALTER TABLE users ADD COLUMN verified TINYINT(1) NOT NULL DEFAULT 0', '8.0.40');
  assert.equal(r.support.algorithm, 'INSTANT');
  assert.equal(r.support.metadataOnly, true);
  assert.equal(r.support.blocksWrites, false);
  assert.equal(r.support.suggestedClause, 'ALGORITHM=INSTANT');
});

test('adding a column with a default rebuilds the table before 8.0.12', () => {
  for (const version of ['5.7.44', '5.6.51', '8.0.11']) {
    const r = alter('ALTER TABLE users ADD COLUMN verified TINYINT(1) NOT NULL DEFAULT 0', version);
    assert.equal(r.support.algorithm, 'INPLACE', version);
    assert.equal(r.support.rebuilds, true, version);
    assert.equal(r.support.blocksWrites, false, version);
    assert.match(r.support.reason, /INSTANT does not exist|rebuilds/, version);
  }
});

test('adding a column in the middle is instant only from 8.0.29', () => {
  const before = alter('ALTER TABLE users ADD COLUMN x INT FIRST', '8.0.28');
  assert.equal(before.support.algorithm, 'INPLACE');
  assert.equal(before.support.rebuilds, true);

  const after = alter('ALTER TABLE users ADD COLUMN x INT FIRST', '8.0.29');
  assert.equal(after.support.algorithm, 'INSTANT');
});

test('INSTANT is refused on a table with a FULLTEXT index', () => {
  const withFulltext = { ...users, hasFulltext: true };
  const r = alter('ALTER TABLE users ADD COLUMN x INT', '8.0.40', withFulltext);
  assert.equal(r.support.algorithm, 'INPLACE');
  assert.equal(r.support.rebuilds, true);
  assert.match(r.support.reason, /FULLTEXT/);
});

test('changing a column type is a copy and blocks writes', () => {
  const r = alter('ALTER TABLE users MODIFY COLUMN id BIGINT NOT NULL', '8.0.40');
  assert.equal(r.support.algorithm, 'COPY');
  assert.equal(r.support.rebuilds, true);
  assert.equal(r.support.blocksWrites, true);
  assert.equal(r.support.suggestedClause, 'ALGORITHM=COPY');
});

test('widening a VARCHAR inside the same length-byte class is metadata only', () => {
  const r = alter('ALTER TABLE users MODIFY COLUMN email VARCHAR(300) NOT NULL', '8.0.40');
  assert.equal(r.support.algorithm, 'INPLACE');
  assert.equal(r.support.rebuilds, false);
  assert.equal(r.support.metadataOnly, true);
});

test('widening a VARCHAR across the 255-byte boundary forces a copy', () => {
  // varchar(50) in utf8mb4 is 200 bytes (1 length byte); varchar(100) is 400 bytes (2 length bytes).
  const r = alter('ALTER TABLE users MODIFY COLUMN short VARCHAR(100)', '8.0.40');
  assert.equal(r.support.algorithm, 'COPY');
  assert.equal(r.support.blocksWrites, true);
});

test('shrinking a VARCHAR forces a copy and warns about truncation', () => {
  const r = alter('ALTER TABLE users MODIFY COLUMN email VARCHAR(100) NOT NULL', '8.0.40');
  assert.equal(r.support.algorithm, 'COPY');
  assert.ok(r.support.dataLoss);
});

test('changing only nullability rebuilds but keeps writes open', () => {
  const r = alter('ALTER TABLE users MODIFY COLUMN status TINYINT NOT NULL', '8.0.40');
  assert.equal(r.support.algorithm, 'INPLACE');
  assert.equal(r.support.rebuilds, true);
  assert.equal(r.support.blocksWrites, false);
});

test('re-stating the same definition changes nothing', () => {
  const r = alter('ALTER TABLE users MODIFY COLUMN status TINYINT', '8.0.40');
  assert.equal(r.support.metadataOnly, true);
  assert.equal(r.support.rebuilds, false);
});

test('changing only a DEFAULT is instant', () => {
  const r = alter('ALTER TABLE users ALTER COLUMN status SET DEFAULT 2', '8.0.40');
  assert.equal(r.support.algorithm, 'INSTANT');
});

test('dropping a column is instant from 8.0.29 and always destroys data', () => {
  const before = alter('ALTER TABLE users DROP COLUMN name', '8.0.28');
  assert.equal(before.support.algorithm, 'INPLACE');
  assert.equal(before.support.rebuilds, true);
  assert.ok(before.support.dataLoss);

  const after = alter('ALTER TABLE users DROP COLUMN name', '8.0.29');
  assert.equal(after.support.algorithm, 'INSTANT');
  assert.ok(after.support.dataLoss);
});

test('a secondary index is built online but reads the table', () => {
  const s = op({ kind: 'add_index', index: { kind: 'index', name: 'idx', columns: ['status'] } }, '8.0.40');
  assert.equal(s.algorithm, 'INPLACE');
  assert.equal(s.rebuilds, false);
  assert.equal(s.blocksWrites, false);
  assert.equal(s.scansTable, true);
  assert.equal(s.suggestedClause, 'ALGORITHM=INPLACE, LOCK=NONE');
});

test('a FULLTEXT index needs LOCK=SHARED, which stops writes', () => {
  const s = op({ kind: 'add_index', index: { kind: 'fulltext', columns: ['name'] } }, '8.0.40');
  assert.equal(s.blocksWrites, true);
  assert.equal(s.suggestedClause, 'ALGORITHM=INPLACE, LOCK=SHARED');
});

test('adding a primary key rebuilds, dropping one copies', () => {
  const add = op({ kind: 'add_index', index: { kind: 'primary', columns: ['id'] } }, '8.0.40');
  assert.equal(add.rebuilds, true);
  assert.equal(add.blocksWrites, false);

  const drop = op({ kind: 'drop_index', name: 'PRIMARY', primary: true }, '8.0.40');
  assert.equal(drop.algorithm, 'COPY');
});

test('dropping and adding a primary key in one statement stays in place', () => {
  const r = alter('ALTER TABLE users DROP PRIMARY KEY, ADD PRIMARY KEY (email)', '8.0.40');
  assert.equal(r.support.algorithm, 'INPLACE');
  assert.equal(r.support.rebuilds, true);
});

test('a foreign key cannot be added online while foreign_key_checks is on', () => {
  const on = op({ kind: 'add_foreign_key', columns: ['status'], refTable: 'x' }, '8.0.40', users, true);
  assert.equal(on.algorithm, 'COPY');
  assert.match(on.reason, /foreign_key_checks/);

  const off = op({ kind: 'add_foreign_key', columns: ['status'], refTable: 'x' }, '8.0.40', users, false);
  assert.equal(off.algorithm, 'INPLACE');
  assert.equal(off.rebuilds, false);
});

test('renaming a table is metadata only on 8.0 and in place on 5.7', () => {
  assert.equal(alter('ALTER TABLE users RENAME TO users_old', '8.0.40').support.algorithm, 'INSTANT');
  const old = alter('ALTER TABLE users RENAME TO users_old', '5.7.44');
  assert.equal(old.support.algorithm, 'INPLACE');
  assert.equal(old.support.rebuilds, false);
});

test('renaming a column is instant from 8.0.28', () => {
  assert.equal(alter('ALTER TABLE users RENAME COLUMN name TO full_name', '8.0.28').support.algorithm, 'INSTANT');
  assert.equal(alter('ALTER TABLE users RENAME COLUMN name TO full_name', '8.0.27').support.algorithm, 'INPLACE');
});

test('CHANGE that keeps the type is a rename, CHANGE that alters it is a copy', () => {
  const rename = alter('ALTER TABLE users CHANGE COLUMN name full_name VARCHAR(100) NOT NULL', '8.0.40');
  assert.equal(rename.support.algorithm, 'INSTANT');

  const retype = alter('ALTER TABLE users CHANGE COLUMN name full_name TEXT NOT NULL', '8.0.40');
  assert.equal(retype.support.algorithm, 'COPY');
});

test('adding an ENUM member at the end is instant, in the middle is a copy', () => {
  const append = alter("ALTER TABLE users MODIFY COLUMN kind ENUM('a','b','c')", '8.0.40');
  assert.equal(append.support.algorithm, 'INSTANT');

  const insert = alter("ALTER TABLE users MODIFY COLUMN kind ENUM('z','a','b')", '8.0.40');
  assert.equal(insert.support.algorithm, 'COPY');
});

test('an AUTO_INCREMENT column or a STORED generated column cannot be added instantly', () => {
  const auto = alter('ALTER TABLE users ADD COLUMN seq INT AUTO_INCREMENT UNIQUE', '8.0.40');
  assert.equal(auto.support.blocksWrites, true);
  assert.equal(auto.support.suggestedClause, 'ALGORITHM=INPLACE, LOCK=SHARED');

  const stored = alter('ALTER TABLE users ADD COLUMN total INT GENERATED ALWAYS AS (status + 1) STORED', '8.0.40');
  assert.equal(stored.support.algorithm, 'COPY');
});

test('a virtual generated column can be added instantly', () => {
  const s = alter('ALTER TABLE users ADD COLUMN v INT GENERATED ALWAYS AS (status + 1) VIRTUAL', '8.0.40');
  assert.equal(s.support.algorithm, 'INSTANT');
});

test('CONVERT TO CHARACTER SET blocks writes', () => {
  const r = alter('ALTER TABLE users CONVERT TO CHARACTER SET latin1', '8.0.40');
  assert.equal(r.support.rebuilds, true);
  assert.equal(r.support.blocksWrites, true);
});

test('ORDER BY rewrites the table', () => {
  const r = alter('ALTER TABLE users ORDER BY email', '8.0.40');
  assert.equal(r.support.algorithm, 'COPY');
});

test('mixing an instant clause with a rebuilding one loses INSTANT', () => {
  const r = alter('ALTER TABLE users ADD COLUMN x INT, ADD INDEX idx_x (x)', '8.0.40');
  assert.equal(r.support.algorithm, 'INPLACE');
  assert.ok(r.support.notes.some((n) => /one algorithm to the whole statement/.test(n)));
});

test('ALGORITHM=INSTANT with LOCK=NONE is rejected by MySQL, and mguard says so', () => {
  const r = alter('ALTER TABLE users ADD COLUMN x INT, ALGORITHM=INSTANT, LOCK=NONE', '8.0.40');
  assert.equal(r.willFail?.code, '1221');
});

test('ALGORITHM=INSTANT on a type change is rejected by MySQL', () => {
  const r = alter('ALTER TABLE users MODIFY COLUMN id BIGINT, ALGORITHM=INSTANT', '8.0.40');
  assert.equal(r.willFail?.code, '1846');
});

test('LOCK=NONE on an operation that needs to block writes is rejected', () => {
  const r = alter('ALTER TABLE users ADD FULLTEXT INDEX ft (name), LOCK=NONE', '8.0.40');
  assert.equal(r.willFail?.code, '1846');
});

test('asking for COPY when INSTANT would do is flagged as slow, not as a failure', () => {
  const r = alter('ALTER TABLE users ADD COLUMN x INT, ALGORITHM=COPY', '8.0.40');
  assert.equal(r.willFail, undefined);
  assert.equal(r.support.algorithm, 'COPY');
  assert.equal(r.support.blocksWrites, true);
  assert.ok(r.support.notes.some((n) => /forces the slow path/.test(n)));
});

test('a statement against an unknown column is judged conservatively', () => {
  const r = alter('ALTER TABLE users MODIFY COLUMN ghost BIGINT', '8.0.40');
  assert.equal(r.support.algorithm, 'COPY');
});

test('a statement against a table mguard cannot see is still classified', () => {
  const r = alter('ALTER TABLE users ADD COLUMN x INT', '8.0.40', null);
  assert.equal(r.support.algorithm, 'INSTANT');
});

test('an unrecognised clause is never assumed safe', () => {
  const stmt = parse('ALTER TABLE users DISCARD TABLESPACE') as AlterStatement;
  const r = classifyAlter(stmt, ctx('8.0.40', users));
  assert.equal(r.support.blocksReads, true);
});

test('statements inside a file split on top-level semicolons only', () => {
  const sql = [
    "-- a comment with a ; inside",
    "ALTER TABLE users ADD COLUMN a VARCHAR(10) DEFAULT 'x;y';",
    "/* block ; comment */",
    'ALTER TABLE users ADD INDEX idx_a (a);',
  ].join('\n');
  const statements = splitStatements(sql).map(parseStatement);
  assert.equal(statements.length, 2);
  assert.equal(statements[0].type, 'alter_table');
  assert.equal(statements[1].type, 'alter_table');
});

test('backticked, schema-qualified and multi-line statements parse', () => {
  const stmt = parse('ALTER TABLE `shop`.`users`\n  ADD COLUMN `a` INT,\n  DROP COLUMN `name`') as AlterStatement;
  assert.equal(stmt.table.schema, 'shop');
  assert.equal(stmt.table.name, 'users');
  assert.equal(stmt.clauses.length, 2);
  assert.equal(stmt.clauses[0].op.kind, 'add_column');
  assert.equal(stmt.clauses[1].op.kind, 'drop_column');
});

test('CREATE INDEX and DROP INDEX parse into index operations', () => {
  const create = parseStatement(splitStatements('CREATE UNIQUE INDEX u ON users (email(20))')[0]);
  assert.equal(create.type, 'create_index');
  if (create.type === 'create_index') {
    assert.equal(create.index.kind, 'unique');
    assert.equal(create.index.name, 'u');
  }

  const drop = parseStatement(splitStatements('DROP INDEX u ON users')[0]);
  assert.equal(drop.type, 'drop_index');
});

test('RENAME TABLE with several pairs parses', () => {
  const stmt = parseStatement(splitStatements('RENAME TABLE a TO b, c TO d')[0]);
  assert.equal(stmt.type, 'rename_table');
  if (stmt.type === 'rename_table') assert.equal(stmt.pairs.length, 2);
});
