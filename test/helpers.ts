import { splitStatements } from '../src/parse';
import { ParsedStatement, parseStatement } from '../src/statements';
import { ClassifyContext } from '../src/classify';
import { ColumnModel, TableModel } from '../src/types';
import { parseVersion } from '../src/version';

export function parse(sql: string): ParsedStatement {
  const statements = splitStatements(sql);
  if (statements.length !== 1) throw new Error(`expected 1 statement, got ${statements.length}`);
  return parseStatement(statements[0]);
}

export function column(partial: Partial<ColumnModel> & { name: string }): ColumnModel {
  return {
    ordinal: 1,
    baseType: 'int',
    typeText: 'int',
    maxChars: null,
    charset: null,
    nullable: true,
    hasDefault: false,
    defaultText: null,
    autoIncrement: false,
    generatedStored: false,
    ...partial,
  };
}

export function table(columns: ColumnModel[], extra: Partial<TableModel> = {}): TableModel {
  return {
    schema: 'shop',
    name: 'users',
    exists: true,
    engine: 'InnoDB',
    rowEstimate: 1_000_000,
    dataLength: 512 * 1024 * 1024,
    indexLength: 256 * 1024 * 1024,
    dataFree: 0,
    rowFormat: 'Dynamic',
    collation: 'utf8mb4_0900_ai_ci',
    createOptions: null,
    columns,
    indexes: [],
    hasFulltext: false,
    totalRowVersions: 0,
    charsetMaxLen: { utf8mb4: 4, utf8: 3, latin1: 1, ascii: 1 },
    ...extra,
  };
}

export function ctx(version: string, live: TableModel | null, foreignKeyChecks = true): ClassifyContext {
  return {
    caps: parseVersion(version),
    foreignKeyChecks,
    strictMode: true,
    table: live,
  };
}
