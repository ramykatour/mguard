import { TableRef } from './parse';
import { ParsedStatement } from './statements';
import { Support, TableModel } from './types';
import { Target } from './inspect';

export interface Rewrite {
  /** The same change with the ALGORITHM/LOCK clause that is valid for it. */
  safeSql: string | null;
  /** pt-online-schema-change command for a table rewrite. */
  ptOsc: string | null;
  /** gh-ost command for a table rewrite. */
  ghOst: string | null;
  /** A staged plan when no single statement is safe (type changes). */
  staged: string | null;
  notes: string[];
}

const INDEX_KEYWORD: Record<string, string> = {
  index: 'INDEX',
  unique: 'UNIQUE INDEX',
  fulltext: 'FULLTEXT INDEX',
  spatial: 'SPATIAL INDEX',
  primary: 'PRIMARY KEY',
};

function quoteIdent(name: string): string {
  return `\`${name.replace(/`/g, '``')}\``;
}

function shellQuote(value: string): string {
  return `"${value.replace(/(["\\$`])/g, '\\$1')}"`;
}

/** The clause list, without the ALGORITHM/LOCK modifiers the author may have added. */
function bareAlterBody(stmt: ParsedStatement): string | null {
  if (stmt.type === 'alter_table') {
    const parts = stmt.clauses
      .filter((c) => c.op.kind !== 'algorithm' && c.op.kind !== 'lock')
      .map((c) => c.raw);
    return parts.length ? parts.join(', ') : null;
  }
  if (stmt.type === 'create_index') {
    const kind = INDEX_KEYWORD[stmt.index.kind] ?? 'INDEX';
    const name = stmt.index.name ? ` ${quoteIdent(stmt.index.name)}` : '';
    return `ADD ${kind}${name} (${stmt.index.columns.join(', ')})`;
  }
  if (stmt.type === 'drop_index') {
    return `DROP INDEX ${quoteIdent(stmt.name)}`;
  }
  if (stmt.type === 'optimize') {
    return null;
  }
  return null;
}

export interface RewriteInput {
  stmt: ParsedStatement;
  support: Support;
  tableRef: TableRef | null;
  table: TableModel | null;
  target: Target;
  /** True when the table is big enough that an online tool is worth the setup. */
  big: boolean;
  /** @@foreign_key_checks on the target server. */
  foreignKeyChecks: boolean;
}

export function buildRewrite(input: RewriteInput): Rewrite {
  const { stmt, support, tableRef, table, target, big, foreignKeyChecks } = input;
  const notes: string[] = [];
  let safeSql: string | null = null;
  let ptOsc: string | null = null;
  let ghOst: string | null = null;
  let staged: string | null = null;

  const body = bareAlterBody(stmt);
  const schema = tableRef?.schema ?? table?.schema ?? target.database ?? 'database';
  const tableName = tableRef?.name ?? table?.name ?? 'table';
  const ref = tableRef?.raw ?? quoteIdent(tableName);

  if (support.suggestedClause && body) {
    if (support.dataLoss && support.metadataOnly) {
    // The lock is not the problem for these: the data is.
    safeSql = null;
    notes.push('the lock is not the risk here: this statement is fast, and the rows it removes do not come back.');
  }

  if (stmt.type === 'optimize') {
      safeSql = null;
    } else if (stmt.type === 'alter_table') {
      safeSql = `ALTER TABLE ${ref} ${body}, ${support.suggestedClause}`;
    } else if (stmt.type === 'create_index' || stmt.type === 'drop_index') {
      safeSql = `ALTER TABLE ${ref} ${body}, ${support.suggestedClause}`;
    }
  }

  const addsForeignKey = stmt.type === 'alter_table'
    && stmt.clauses.some((c) => c.op.kind === 'add_foreign_key');

  if (addsForeignKey && foreignKeyChecks && body && stmt.type === 'alter_table') {
    // With foreign_key_checks=0 MySQL can add the constraint in place.
    safeSql = `SET SESSION foreign_key_checks = 0;\nALTER TABLE ${ref} ${body}, ALGORITHM=INPLACE, LOCK=NONE;`;
    notes.push('with foreign_key_checks=0 MySQL skips validation of the rows that are already there, so check for orphans yourself first (SELECT ... LEFT JOIN ... WHERE parent.id IS NULL).');
  }

  const rewritesTable = support.rebuilds && !support.metadataOnly;
  const blocksWrites = support.blocksWrites;

  if (body && !addsForeignKey && (rewritesTable || blocksWrites) && stmt.type !== 'optimize') {
    if (big || support.algorithm === 'COPY') {
      ptOsc = [
        'pt-online-schema-change',
        `  --alter ${shellQuote(body)}`,
        `  --host ${target.host} --port ${target.port} --user ${target.user}`,
        '  --max-load Threads_running=30 --critical-load Threads_running=100',
        '  --chunk-time 0.5 --alter-foreign-keys-method auto',
        '  --print --execute',
        `  D=${schema},t=${tableName}`,
      ].join(' \\\n');
      ghOst = [
        'gh-ost',
        `  --host=${target.host} --port=${target.port} --user=${target.user}`,
        `  --database=${schema} --table=${tableName}`,
        `  --alter=${shellQuote(body)}`,
        '  --allow-on-master --concurrent-rowcount --exact-rowcount',
        '  --max-load "Threads_running=30" --critical-load "Threads_running=100"',
        '  --chunk-size=1000 --initially-drop-ghost-table --initially-drop-old-table',
        '  --execute',
      ].join(' \\\n');
      notes.push('Both online tools need a replica or a binlog, and both are a separate install. Run them with --dry-run first.');
      notes.push('gh-ost refuses to run on a table with triggers; pt-online-schema-change refuses to run on a table with foreign keys pointing at it unless --alter-foreign-keys-method is set.');
    }
  }

  if (stmt.type === 'alter_table' && support.algorithm === 'COPY' && /^(modify|change)_column$/.test(stmt.clauses[0]?.op.kind ?? '')) {
    const op = stmt.clauses[0].op;
    if (op.kind === 'modify_column' || op.kind === 'change_column') {
      const col = op.column.name;
      staged = [
        `-- 1. add the new column next to the old one (this step is instant)`,
        `ALTER TABLE ${ref} ADD COLUMN ${quoteIdent(`${col}_new`)} ${col === op.column.name ? op.column.typeText : op.column.typeText} NULL, ALGORITHM=INSTANT;`,
        `-- 2. backfill it in batches from the application or a script, in small commits`,
        `UPDATE ${ref} SET ${quoteIdent(`${col}_new`)} = ${quoteIdent(col === op.column.name ? col : op.column.name)} WHERE ${quoteIdent(`${col}_new`)} IS NULL LIMIT 1000;`,
        `-- 3. when it is caught up, swap the names in one instant step and drop the old column`,
        `ALTER TABLE ${ref} RENAME COLUMN ${quoteIdent(col)} TO ${quoteIdent(`${col}_old`)}, RENAME COLUMN ${quoteIdent(`${col}_new`)} TO ${quoteIdent(col)};`,
      ].join('\n');
    }
  }

  if (support.dataLoss && support.metadataOnly) {
    // The lock is not the problem for these: the data is.
    safeSql = null;
    notes.push('the lock is not the risk here: this statement is fast, and the rows it removes do not come back.');
  }

  if (support.dataLoss && support.metadataOnly) {
    // The lock is not the problem for these: the data is.
    safeSql = null;
    notes.push('the lock is not the risk here: this statement is fast, and the rows it removes do not come back.');
  }

  if (stmt.type === 'optimize') {
    notes.push('OPTIMIZE TABLE does not accept ALGORITHM or LOCK, so there is no safe clause to add. Run it on a replica, or use ALTER TABLE ... ENGINE=InnoDB, ALGORITHM=INPLACE, LOCK=NONE instead.');
  }

  return { safeSql, ptOsc, ghOst, staged, notes };
}
