#!/usr/bin/env node
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const check_1 = require("./check");
const report_1 = require("./report");
const mcp_1 = require("./mcp");
const version_info_1 = require("./version-info");
const HELP = `${version_info_1.TOOL_NAME} ${version_info_1.VERSION} — know before you ALTER.

Reads SQL migration files, connects to MySQL read-only, and tells you for every
statement: will it run instantly, in place, or by copying the table? How long
will that take? Will it block writes, or queue behind an open transaction? And
what should you run instead?

USAGE
  mguard check <path...> [options]
  mguard mcp [--url <url>]
  mguard --help
  mguard --version

ARGUMENTS
  <path...>              A .sql file or a directory (searched recursively).

CONNECTION
  --url <url>            mysql://user:password@host:3306/database
                         Also read from MGUARD_URL, MYSQL_URL or DATABASE_URL.
  --offline              Classify without connecting. No table sizes, no open
                         transaction check; rules follow --server-version.
  --server-version <v>   Version to assume offline (default ${check_1.DEFAULT_OPTIONS.serverVersion}).

WHAT COUNTS AS DANGEROUS
  --long-txn-seconds <n>   A transaction open this long can block the metadata
                           lock (default ${check_1.DEFAULT_OPTIONS.longTxnSeconds}).
  --big-table-rows <n>     A table this large counts as big (default ${check_1.DEFAULT_OPTIONS.bigTableRows}).
  --big-table-mb <n>       A table this large counts as big (default ${check_1.DEFAULT_OPTIONS.bigTableMb}).
  --throughput-mb-s <n>    Copy speed used for the duration estimate (default ${check_1.DEFAULT_OPTIONS.throughputMbS}).
  --exact-rows             COUNT(*) each table instead of using InnoDB's estimate.
                           Accurate, but a full scan: do not use on production.

OUTPUT
  --json                 Machine-readable report for CI.
  --no-color             Plain text (NO_COLOR is also honoured).
  --fail-on <level>      danger (default), warn, or never.

EXIT CODES
  0  no statement at the chosen failure level
  1  at least one statement at the chosen failure level
  2  mguard could not run (bad arguments, connection failure)

EXAMPLES
  mguard check ./migrations --url mysql://root@127.0.0.1:3306/shop
  mguard check ./migrations --offline --server-version 5.7.44
  mguard check ./migrations --url "$DATABASE_URL" --json --fail-on warn
  mguard mcp --url "$DATABASE_URL"        # one MCP tool over stdio

mguard never writes to your database: it only issues SELECTs against
information_schema and performance_schema.
`;
function fail(message) {
    process.stderr.write(`${version_info_1.TOOL_NAME}: ${message}\n`);
    process.exit(2);
}
function parseArgs(argv) {
    const paths = [];
    let command = 'check';
    let commandSet = false;
    let json = false;
    let color = true;
    const options = { ...check_1.DEFAULT_OPTIONS, paths: [] };
    const readValue = (name, inline, index) => {
        if (inline !== undefined)
            return { value: inline, index };
        const next = argv[index + 1];
        if (next === undefined || next.startsWith('--'))
            fail(`${name} needs a value`);
        return { value: next, index: index + 1 };
    };
    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        if (!arg.startsWith('-')) {
            if (!commandSet && (arg === 'check' || arg === 'mcp')) {
                command = arg;
                commandSet = true;
            }
            else {
                commandSet = true;
                paths.push(arg);
            }
            continue;
        }
        const [flag, inline] = arg.includes('=') ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [arg, undefined];
        switch (flag) {
            case '--help':
            case '-h':
                command = 'help';
                commandSet = true;
                break;
            case '--version':
            case '-v':
                command = 'version';
                commandSet = true;
                break;
            case '--url': {
                const { value, index } = readValue('--url', inline, i);
                options.url = value;
                i = index;
                break;
            }
            case '--offline':
                options.offline = true;
                break;
            case '--json':
                json = true;
                break;
            case '--no-color':
                color = false;
                break;
            case '--color':
                color = true;
                break;
            case '--exact-rows':
                options.exactRows = true;
                break;
            case '--server-version': {
                const { value, index } = readValue('--server-version', inline, i);
                options.serverVersion = value;
                i = index;
                break;
            }
            case '--long-txn-seconds': {
                const { value, index } = readValue('--long-txn-seconds', inline, i);
                options.longTxnSeconds = Number(value);
                if (!Number.isFinite(options.longTxnSeconds))
                    fail('--long-txn-seconds must be a number');
                i = index;
                break;
            }
            case '--big-table-rows': {
                const { value, index } = readValue('--big-table-rows', inline, i);
                options.bigTableRows = Number(value);
                if (!Number.isFinite(options.bigTableRows))
                    fail('--big-table-rows must be a number');
                i = index;
                break;
            }
            case '--big-table-mb': {
                const { value, index } = readValue('--big-table-mb', inline, i);
                options.bigTableMb = Number(value);
                if (!Number.isFinite(options.bigTableMb))
                    fail('--big-table-mb must be a number');
                i = index;
                break;
            }
            case '--throughput-mb-s': {
                const { value, index } = readValue('--throughput-mb-s', inline, i);
                options.throughputMbS = Number(value);
                if (!Number.isFinite(options.throughputMbS) || options.throughputMbS <= 0)
                    fail('--throughput-mb-s must be a positive number');
                i = index;
                break;
            }
            case '--fail-on': {
                const { value, index } = readValue('--fail-on', inline, i);
                if (value !== 'danger' && value !== 'warn' && value !== 'never')
                    fail('--fail-on must be danger, warn or never');
                options.failOn = value;
                i = index;
                break;
            }
            default:
                fail(`unknown option ${flag}. Run ${version_info_1.TOOL_NAME} --help.`);
        }
    }
    if (command === 'check' && !options.url) {
        options.url = process.env.MGUARD_URL ?? process.env.MYSQL_URL ?? process.env.DATABASE_URL;
    }
    if (command === 'check' && !options.url) {
        options.offline = true;
    }
    options.paths = paths;
    return { command, paths, options, json, color };
}
async function main() {
    const argv = process.argv.slice(2);
    if (argv.length === 0) {
        process.stdout.write(HELP);
        return;
    }
    const parsed = parseArgs(argv);
    if (parsed.command === 'help') {
        process.stdout.write(HELP);
        return;
    }
    if (parsed.command === 'version') {
        process.stdout.write(`${version_info_1.TOOL_NAME} ${version_info_1.VERSION}\n`);
        return;
    }
    if (parsed.command === 'mcp') {
        await (0, mcp_1.runMcpServer)(parsed.options.url);
        return;
    }
    if (parsed.paths.length === 0)
        fail('give me at least one .sql file or directory. Run mguard --help.');
    let report;
    try {
        report = await (0, check_1.runCheck)(parsed.options, version_info_1.VERSION);
    }
    catch (error) {
        fail(error.message);
    }
    const useColor = parsed.color && process.stdout.isTTY && !process.env.NO_COLOR;
    const output = parsed.json ? (0, report_1.renderJson)(report) : (0, report_1.renderText)(report, { color: useColor, cwd: process.cwd() });
    process.stdout.write(output);
    process.exitCode = report.exitCode;
}
main().catch((error) => {
    process.stderr.write(`${version_info_1.TOOL_NAME}: ${error.message}\n`);
    process.exit(2);
});
