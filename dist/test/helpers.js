"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.parse = parse;
exports.column = column;
exports.table = table;
exports.ctx = ctx;
const parse_1 = require("../src/parse");
const statements_1 = require("../src/statements");
const version_1 = require("../src/version");
function parse(sql) {
    const statements = (0, parse_1.splitStatements)(sql);
    if (statements.length !== 1)
        throw new Error(`expected 1 statement, got ${statements.length}`);
    return (0, statements_1.parseStatement)(statements[0]);
}
function column(partial) {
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
function table(columns, extra = {}) {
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
function ctx(version, live, foreignKeyChecks = true) {
    return {
        caps: (0, version_1.parseVersion)(version),
        foreignKeyChecks,
        strictMode: true,
        table: live,
    };
}
