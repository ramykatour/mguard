# mguard

Know before you `ALTER`. mguard reads your SQL migration files, looks at your real
MySQL tables, and tells you which statements will lock the table, for how long,
and what to run instead.

```
npx mguard-cli check ./migrations --url mysql://app@db.internal:3306/shop
```

## The problem

An `ALTER TABLE` on a big MySQL table does not fail loudly. It quietly takes an
exclusive metadata lock, copies the table, and the application freezes for as
long as the copy takes. Every query that arrives while the copy runs queues
behind the `ALTER`, so a 40-second copy becomes a 40-second outage.

The usual cause is that nobody knew the table had 9 million rows. The migration
was tested on a developer laptop with twelve rows, where every `ALTER` takes a
millisecond. gh-ost and pt-online-schema-change solve the execution problem, but
you have to know you need them first, and they only help if you already know
which statements are dangerous. Most tools either run the change or analyse it
inside their own platform.

mguard answers the question before you run anything, from the server you are
actually deploying to.

## What it looks like

A migration that looks careful and is not. The author pinned `ALGORITHM=INPLACE`
because "in place" sounds safe:

```sql
ALTER TABLE users ADD COLUMN email_verified TINYINT(1) NOT NULL DEFAULT 0, ALGORITHM=INPLACE;
```

```
$ npx mguard-cli check examples/green-to-red/001_before.sql --url mysql://root@127.0.0.1:3307/shop

examples/green-to-red/001_before.sql
  [1] line 2  ALTER TABLE users ADD COLUMN email_verified TINYINT(1) NOT NULL DEFAULT 0, ALGORITHM=INPLACE
      shop.users  995.3K (est.) rows  147.8 MB (64.6 MB data, 83.2 MB index)  Dynamic
      INPLACE  ·  rewrites the table  ·  writes open  ·  ~4s to rebuild ~147.8 MB at 40 MB/s
      DANGER  rewrites 147.8 MB (995.3K rows) with writes still open: ~4s, plus IO and replica lag
              you pinned ALGORITHM=INPLACE, and INPLACE rebuilds the table for ADD/DROP COLUMN.
              Without the clause MySQL would take the INSTANT path and touch no row at all.
              run instead:
                ALTER TABLE users ADD COLUMN email_verified TINYINT(1) NOT NULL DEFAULT 0, ALGORITHM=INSTANT

1 statement: 0 ok  ·  0 warnings  ·  1 dangerous
exit 1 — this migration set is not safe to run as written
```

Remove the clause and the same change is free:

```
$ npx mguard-cli check examples/green-to-red/002_after.sql --url mysql://root@127.0.0.1:3307/shop

examples/green-to-red/002_after.sql
  [1] line 2  ALTER TABLE users ADD COLUMN email_verified TINYINT(1) NOT NULL DEFAULT 0
      shop.users  995.3K (est.) rows  147.8 MB (64.6 MB data, 83.2 MB index)  Dynamic
      INSTANT  ·  metadata only  ·  writes open  ·  under a second (metadata only)
      OK      metadata only: no row is read or written

1 statement: 1 ok  ·  0 warnings  ·  0 dangerous
exit 0
```

The `INSTANT` verdict above is the one MySQL actually gave when the statement was
run on 8.0.40; the `INPLACE` one was measured by running the pinned version too.
Both tables, row counts and sizes are read live from `information_schema`.

A type change has no fast path, so mguard says so and hands you the command that
does work:

```
  [5] line 2  ALTER TABLE orders MODIFY COLUMN user_id BIGINT NOT NULL
      shop.orders  299.1K (est.) rows  28.1 MB (18.5 MB data, 9.5 MB index)  Dynamic
      COPY  ·  rewrites the table  ·  writes blocked  ·  ~1s to copy ~28.1 MB at 20 MB/s
      DANGER  writes are blocked for ~1s on 299.1K rows
              changing the type from int to BIGINT rewrites every row with ALGORITHM=COPY,
              and writes are blocked for the whole copy.
              or with an online schema change tool:
                pt-online-schema-change \
                  --alter "MODIFY COLUMN user_id BIGINT NOT NULL" \
                  --host 127.0.0.1 --port 3307 --user root \
                  --max-load Threads_running=30 --critical-load Threads_running=100 \
                  --chunk-time 0.5 --alter-foreign-keys-method auto \
                  --print --execute \
                  D=shop,t=orders
```

## Why an open transaction matters more than the copy

An `ALTER` waits for an exclusive metadata lock. If one session has held a
transaction open for ten minutes, the `ALTER` queues behind it, and every query
on that table queues behind the `ALTER`. That is how a one-second metadata change
takes a site down. mguard reads `INNODB_TRX`, `performance_schema.data_locks` and
`metadata_locks` and names the sessions in the way:

```
      INSTANT  ·  metadata only  ·  writes open  ·  under a second (metadata only)
      DANGER  will wait behind 1 open transaction (1.2s) and block every query on the table while it waits
              open transactions in the way:
                thread 812 app@10.0.4.19 · 1.2s old · 1 rows locked · RUNNING · UPDATE users SET name = ? WHERE id = ?
              the ALTER queues behind it, and every new query on the table queues behind the ALTER
```

This was captured against a real MySQL 8.0.40 with a second session holding a row
lock, and it is covered by an integration test.

## Install and run

```
npx mguard-cli check ./migrations --url mysql://user:pass@host:3306/database
```

The package is called `mguard-cli`; it installs a command called `mguard`. It
ships compiled JavaScript, so `npx` runs it without a build step. It needs Node
18 or newer. There are no API keys, no telemetry and no network calls
other than to the database you name.

Useful flags:

| Flag | Meaning |
| --- | --- |
| `--url` | Connection string. Also read from `MGUARD_URL`, `MYSQL_URL` or `DATABASE_URL`. |
| `--json` | Machine-readable report, for CI logs and agents. |
| `--fail-on danger\|warn\|never` | What makes the exit code non-zero. Default `danger`. |
| `--long-txn-seconds` | How old an open transaction must be to count as a blocker. Default 60. |
| `--big-table-rows`, `--big-table-mb` | When a table counts as big. Defaults 100000 rows / 1024 MB. |
| `--throughput-mb-s` | Copy speed used for the duration estimate. Default 40. |
| `--exact-rows` | `COUNT(*)` each table instead of InnoDB's estimate. Accurate, and a full scan. |
| `--offline` | Classify without connecting (rules only, no sizes). Pair with `--server-version`. |

Exit codes: `0` nothing at the chosen level, `1` something dangerous, `2` mguard
could not run.

### In CI

```yaml
- run: npx mguard-cli check ./migrations --url "$DATABASE_URL" --fail-on danger
```

A red build here is cheaper than a frozen shop.

### As an MCP tool

The same check, exposed as one tool so a coding agent can ask before it writes a
migration. Same code, no rewrite:

```json
{ "command": "npx", "args": ["mguard-cli", "mcp"], "env": { "MGUARD_URL": "mysql://..." } }
```

The tool is `check_migrations` and takes `path`, optional `url`, `format`
(`text` or `json`), `long_txn_seconds`, `big_table_rows`, `fail_on` and `offline`.
The server speaks JSON-RPC over stdio and needs no extra dependency.

## What it checks

Every rule comes from the MySQL manual's online DDL support matrix (section
17.12.1, "Online DDL Operations"), gated by the version the server reports, and
cross-checked against a real MySQL 8.0.40 by running the statements:

* **Adding a column** is `INSTANT` on 8.0.12+, `INPLACE` and a full rebuild
  before that, and loses `INSTANT` on a table with a `FULLTEXT` index or
  `ROW_FORMAT=COMPRESSED`, or after 64 instant row versions.
* **Changing a column type** is always `COPY`: the table is rewritten and writes
  stop. `VARCHAR` extensions are metadata-only when the length prefix stays one
  byte, and a copy when it grows to two.
* **Dropping a column** is `INSTANT` on 8.0.29+ and a rebuild before that, and is
  always flagged as data loss.
* **Renaming** a table or a column is metadata-only, and still needs an exclusive
  metadata lock.
* **Adding a foreign key** with `foreign_key_checks=1` cannot be done in place
  (MySQL answers error 1846); mguard gives you the `foreign_key_checks=0` form.
* **Adding a `FULLTEXT` or `SPATIAL` index** needs `LOCK=SHARED`, which stops
  writes even though the operation is "in place".
* **Adding a secondary index** is online, but reads the whole table; mguard says
  how big that read is.
* **Statements MySQL will refuse** are called out before they run: pinning
  `ALGORITHM=INSTANT` next to `LOCK=NONE` (error 1221), or `ALGORITHM=INSTANT` on
  a type change (error 1846).

For each statement mguard prints a verdict (`OK`, `WARN`, `DANGER`), the reason,
the estimated duration, the open transactions in the way, and the exact clause
or command to run instead.

## It never writes to your database

mguard only issues `SELECT`s against `information_schema` and
`performance_schema`. It opens one connection, puts it in read-only transaction
mode, sets a short `lock_wait_timeout`, and closes it. It never executes DDL and
never runs a migration. The integration test fingerprints the schema and row
counts before and after a run and asserts they are identical.

## Limits, and what is not tested

* **MySQL 5.6, 5.7, 8.0 and 8.4** are classified from the manual's matrix, but
  only **8.0.40** was run for real here. The 5.7 rules (no `INSTANT` at all, so
  `ADD COLUMN` rebuilds) come from the manual and are covered by unit tests, not
  by a live 5.7 server.
* **MariaDB** is detected and its version gates are applied, but its online DDL
  differs from MySQL in places. Treat its verdicts as advisory; mguard says so in
  the report.
* **Durations are estimates.** A copy runs at whatever your disks and buffer pool
  allow; the `--throughput-mb-s` figure is a guess you can correct. Run the
  rewrite on a replica first.
* **Row counts are InnoDB estimates** unless you pass `--exact-rows`.
* **Stored programs** (`CREATE PROCEDURE`, triggers) are listed but not analysed.
  DML (`INSERT`, `UPDATE`) is ignored: this is a DDL checker.
* **The blocking check needs the `PROCESS` privilege.** Without it MySQL only
  shows the account its own transactions, and mguard says so rather than
  pretending the table is clear.
* **A column that an earlier migration adds** is tracked inside one run, but a
  migration that depends on a column added by a different, already-applied file
  is classified conservatively if the column is not on the server yet.

## Development

```
npm install
npm test                     # unit tests, no database needed
MGUARD_TEST_URL='mysql://root@127.0.0.1:3306/testdb' npm run test:integration
```

## License

MIT. Copyright (c) 2026 Ramy Katour.
