"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.runMcpServer = runMcpServer;
/**
 * The same check, exposed as one MCP tool over stdio, so a coding agent can
 * call it before it writes a migration. No SDK, no extra dependency: the
 * transport is newline-delimited JSON-RPC 2.0.
 */
const node_readline_1 = __importDefault(require("node:readline"));
const check_1 = require("./check");
const report_1 = require("./report");
const version_info_1 = require("./version-info");
const TOOL_DEFINITION = {
    name: 'check_migrations',
    title: 'Check MySQL migrations for locks',
    description: 'Read SQL migration files and report, for each statement, whether MySQL will run it instantly, in place, or by copying the table; how long it will take; whether it will block writes or queue behind an open transaction; and the safe rewrite to run instead. Connects read-only: it only ever issues SELECTs and never executes DDL.',
    inputSchema: {
        type: 'object',
        properties: {
            path: {
                oneOf: [
                    { type: 'string' },
                    { type: 'array', items: { type: 'string' } },
                ],
                description: 'File or directory containing .sql migrations. Directories are searched recursively.',
            },
            url: {
                type: 'string',
                description: 'MySQL connection URL, e.g. mysql://user:pass@host:3306/db. Falls back to MYSQL_URL or the server default.',
            },
            format: {
                type: 'string',
                enum: ['text', 'json'],
                description: 'Output format. Use json when you want to parse the result.',
            },
            long_txn_seconds: {
                type: 'number',
                description: 'Flag open transactions older than this many seconds as blockers. Default 60.',
            },
            big_table_rows: {
                type: 'number',
                description: 'A table with at least this many rows counts as large. Default 100000.',
            },
            fail_on: {
                type: 'string',
                enum: ['danger', 'warn', 'never'],
                description: 'Which verdict makes the check fail. Default danger.',
            },
            offline: {
                type: 'boolean',
                description: 'Classify without connecting. No table sizes, no transaction check.',
            },
        },
        required: ['path'],
    },
};
function textResult(text, isError = false) {
    return { content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) };
}
function asStringArray(value) {
    if (Array.isArray(value))
        return value.map(String);
    if (typeof value === 'string')
        return [value];
    return [];
}
async function runMcpServer(defaultUrl) {
    const send = (payload) => {
        process.stdout.write(`${JSON.stringify(payload)}\n`);
    };
    const handleToolCall = async (params) => {
        const args = (params?.arguments ?? {});
        const paths = asStringArray(args.path);
        if (paths.length === 0)
            return textResult('check_migrations needs a "path" argument.', true);
        const options = {
            ...check_1.DEFAULT_OPTIONS,
            paths,
            url: args.url ?? defaultUrl ?? process.env.MGUARD_URL ?? process.env.MYSQL_URL ?? process.env.DATABASE_URL,
            offline: args.offline === true || (!args.url && !defaultUrl && !process.env.MGUARD_URL && !process.env.MYSQL_URL && !process.env.DATABASE_URL),
            longTxnSeconds: typeof args.long_txn_seconds === 'number' ? args.long_txn_seconds : check_1.DEFAULT_OPTIONS.longTxnSeconds,
            bigTableRows: typeof args.big_table_rows === 'number' ? args.big_table_rows : check_1.DEFAULT_OPTIONS.bigTableRows,
            failOn: args.fail_on ?? check_1.DEFAULT_OPTIONS.failOn,
        };
        try {
            const report = await (0, check_1.runCheck)(options, version_info_1.VERSION);
            const text = args.format === 'json'
                ? (0, report_1.renderJson)(report)
                : (0, report_1.renderText)(report, { color: false, cwd: process.cwd() });
            return textResult(text);
        }
        catch (error) {
            return textResult(`mguard could not run: ${error.message}`, true);
        }
    };
    const handle = async (request) => {
        switch (request.method) {
            case 'initialize':
                return {
                    jsonrpc: '2.0',
                    id: request.id ?? null,
                    result: {
                        protocolVersion: request.params?.protocolVersion ?? '2024-11-05',
                        capabilities: { tools: {} },
                        serverInfo: { name: version_info_1.TOOL_NAME, version: version_info_1.VERSION },
                    },
                };
            case 'notifications/initialized':
            case 'initialized':
                return null;
            case 'ping':
                return { jsonrpc: '2.0', id: request.id ?? null, result: {} };
            case 'tools/list':
                return { jsonrpc: '2.0', id: request.id ?? null, result: { tools: [TOOL_DEFINITION] } };
            case 'tools/call': {
                const name = request.params?.name;
                if (name !== TOOL_DEFINITION.name) {
                    return {
                        jsonrpc: '2.0',
                        id: request.id ?? null,
                        error: { code: -32602, message: `Unknown tool: ${String(name)}` },
                    };
                }
                const result = await handleToolCall(request.params);
                return { jsonrpc: '2.0', id: request.id ?? null, result };
            }
            default:
                return {
                    jsonrpc: '2.0',
                    id: request.id ?? null,
                    error: { code: -32601, message: `Method not found: ${request.method}` },
                };
        }
    };
    const rl = node_readline_1.default.createInterface({ input: process.stdin });
    let queue = Promise.resolve();
    rl.on('line', (line) => {
        const trimmed = line.trim();
        if (!trimmed)
            return;
        queue = queue.then(async () => {
            let request;
            try {
                request = JSON.parse(trimmed);
            }
            catch {
                send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
                return;
            }
            try {
                const response = await handle(request);
                if (response)
                    send(response);
            }
            catch (error) {
                send({
                    jsonrpc: '2.0',
                    id: request.id ?? null,
                    error: { code: -32603, message: error.message },
                });
            }
        });
    });
    await new Promise((resolve) => {
        rl.on('close', () => {
            queue.finally(() => resolve());
        });
    });
}
