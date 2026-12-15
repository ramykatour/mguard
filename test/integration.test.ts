/**
 * These tests need a real MySQL. Point MGUARD_TEST_URL at a throwaway server:
 *
 *   MGUARD_TEST_URL='mysql://root@127.0.0.1:3306/mguard_test' npm run test:integration
 *
 * They create and drop a schema named mguard_it. Without the variable the whole
 * file is skipped, so `npm test` stays runnable anywhere.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import mysql from 'mysql2/promise';
import { DEFAULT_OPTIONS, runCheck } from '../src/check';
import { VERSION } from '../src/version-info';

const url = process.env.MGUARD_TEST_URL;
const skip = url ? false : 'set MGUARD_TEST_URL to run the integration tests';

function options(paths: string[], extra: Partial<typeof DEFAULT_OPTIONS> = {}) {
  return { ...DEFAULT_OPTIONS, paths, url, ...extra };
}

async function admin(): Promise<mysql.Connection> {
  return mysql.createConnection({ uri: url as string, multipleStatements: false });
}

test('mguard classifies a real MySQL schema without touching it', { skip }, async (t) => {
  const conn = await admin();
  t.after(async () => {
    await conn.end();
  });
  const [versionRows] = await conn.query<mysql.RowDataPacket[]>('SELECT VERSION() AS v');
  const serverVersion = String(versionRows[0].v);
  const dbName = new URL(url as string).pathname.slice(1) || 'mguard_it';

  await conn.query('DROP TABLE IF EXISTS mguard_it_orders');
  await conn.query('DROP TABLE IF EXISTS mguard_it_users');
  await conn.query(`CREATE TABLE mguard_it_users (
    id INT NOT NULL AUTO_INCREMENT,
    email VARCHAR(255) NOT NULL,
    name VARCHAR(100) NOT NULL,
    status TINYINT NOT NULL DEFAULT 1,
    PRIMARY KEY (id),
    KEY idx_email (email)
  ) ENGINE=InnoDB`);
  await conn.query(`CREATE TABLE mguard_it_orders (
    id BIGINT NOT NULL AUTO_INCREMENT,
    user_id INT NOT NULL,
    note VARCHAR(255) DEFAULT NULL,
    PRIMARY KEY (id)
  ) ENGINE=InnoDB`);
  await conn.query("INSERT INTO mguard_it_users (email, name) VALUES ('a@example.com','a'),('b@example.com','b')");
  await conn.query('INSERT INTO mguard_it_orders (user_id, note) VALUES (1, NULL), (2, NULL)');
  await conn.query('ANALYZE TABLE mguard_it_users, mguard_it_orders');

  const before = await schemaFingerprint(conn, dbName);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mguard-it-'));
  fs.writeFileSync(path.join(dir, '001_add_column.sql'), 'ALTER TABLE mguard_it_users ADD COLUMN verified TINYINT(1) NOT NULL DEFAULT 0;');
  fs.writeFileSync(path.join(dir, '002_change_type.sql'), 'ALTER TABLE mguard_it_orders MODIFY COLUMN user_id BIGINT NOT NULL;');
  fs.writeFileSync(path.join(dir, '003_drop_column.sql'), 'ALTER TABLE mguard_it_users DROP COLUMN name;');
  fs.writeFileSync(path.join(dir, '004_index.sql'), 'CREATE INDEX idx_status ON mguard_it_users (status);');

  const report = await runCheck(options([dir]), VERSION);

  const byKind = report.statements;
  assert.equal(byKind.length, 4);

  const addColumn = byKind[0];
  assert.equal(addColumn.algorithm, 'INSTANT', `on ${serverVersion} ADD COLUMN should be instant`);
  assert.equal(addColumn.level, 'ok');

  const changeType = byKind[1];
  assert.equal(changeType.algorithm, 'COPY');
  assert.equal(changeType.blocksWrites, true);
  assert.notEqual(changeType.level, 'ok', 'a table copy is never "ok"');

  const dropColumn = byKind[2];
  assert.equal(dropColumn.level, 'danger');
  assert.ok(dropColumn.dataLoss);

  const index = byKind[3];
  assert.equal(index.algorithm, 'INPLACE');
  assert.equal(index.blocksWrites, false);

  assert.equal(report.exitCode, 1);

  // The read-only promise: the schema and the row counts are untouched.
  const after = await schemaFingerprint(conn, dbName);
  assert.deepEqual(after, before, 'mguard changed the schema');
});

test('mguard reports the open transaction that would block the metadata lock', { skip }, async (t) => {
  const conn = await admin();
  t.after(async () => {
    await conn.end();
  });
  const dbName = new URL(url as string).pathname.slice(1) || 'mguard_it';

  await conn.query('DROP TABLE IF EXISTS mguard_it_lock');
  await conn.query('CREATE TABLE mguard_it_lock (id INT PRIMARY KEY, v INT) ENGINE=InnoDB');
  await conn.query('INSERT INTO mguard_it_lock VALUES (1, 1), (2, 2)');
  await conn.query('ANALYZE TABLE mguard_it_lock');

  // A separate session holds a row lock and keeps its transaction open.
  const blocker = await mysql.createConnection({ uri: url as string });
  await blocker.query('START TRANSACTION');
  await blocker.query('UPDATE mguard_it_lock SET v = v + 1 WHERE id = 1');

  try {
    // Give the transaction an age so the default threshold catches it.
    await new Promise((resolve) => setTimeout(resolve, 1200));

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mguard-lock-'));
    fs.writeFileSync(path.join(dir, '001_alter.sql'), 'ALTER TABLE mguard_it_lock ADD COLUMN note VARCHAR(10);');

    const report = await runCheck(options([dir], { longTxnSeconds: 1 }), VERSION);
    const finding = report.statements[0];

    assert.ok(finding.lockHolders.length > 0, 'expected the open transaction to be found');
    assert.equal(finding.level, 'danger');
    assert.match(finding.headline, /wait behind/);
    assert.equal(report.exitCode, 1);

    // mguard must not have killed or committed anything.
    const [rows] = await blocker.query<mysql.RowDataPacket[]>('SELECT COUNT(*) AS n FROM mguard_it_lock');
    assert.equal(Number(rows[0].n), 2);
  } finally {
    await blocker.query('ROLLBACK');
    await blocker.end();
    await conn.query('DROP TABLE IF EXISTS mguard_it_lock');
  }
  void dbName;
});

async function schemaFingerprint(conn: mysql.Connection, db: string): Promise<unknown> {
  const [tables] = await conn.query<mysql.RowDataPacket[]>(
    'SELECT TABLE_NAME, TABLE_ROWS FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME LIKE ? ORDER BY TABLE_NAME',
    [db, 'mguard_it%'],
  );
  const out: Record<string, unknown> = {};
  for (const t of tables) {
    const name = String(t.TABLE_NAME);
    const [create] = await conn.query<mysql.RowDataPacket[]>(`SHOW CREATE TABLE \`${db}\`.\`${name}\``);
    const [count] = await conn.query<mysql.RowDataPacket[]>(`SELECT COUNT(*) AS n FROM \`${db}\`.\`${name}\``);
    out[name] = { ddl: create[0]['Create Table'], rows: Number(count[0].n) };
  }
  return out;
}
