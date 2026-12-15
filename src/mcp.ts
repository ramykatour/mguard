/**
 * The same check, exposed as one MCP tool over stdio, so a coding agent can
 * call it before it writes a migration. No SDK, no extra dependency: the
 * transport is newline-delimited JSON-RPC 2.0.
 */
import readline from 'node:readline';
import { DEFAULT_OPTIONS, Options, Report, runCheck } from './check';
import { renderJson, renderText } from './report';
import { TOOL_NAME, VERSION } from './version-info';

interface RpcRequest {
  jsonrpc: '2.0';
  id?: number | string | null;
  method: string;
  params?: Record<string, unknown>;
}

const TOOL_DEFINITION = {
  name: 'check_migrations',
  title: 'Check MySQL migrations for locks',
  description:
    'Read SQL migration files and report, for each statement, whether MySQL will run it instantly, in place, or by copying the table; how long it will take; whether it will block writes or queue behind an open transaction; and the safe rewrite to run instead. Connects read-only: it only ever issues SELECTs and never executes DDL.',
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

function textResult(text: string, isError = false) {
  return { content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) };
}

function asStringArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === 'string') return [value];
  return [];
}

export async function runMcpServer(defaultUrl?: string): Promise<void> {
  const send = (payload: unknown) => {
    process.stdout.write(`${JSON.stringify(payload)}\n`);
  };

  const handleToolCall = async (params: Record<string, unknown> | undefined) => {
    const args = (params?.arguments ?? {}) as Record<string, unknown>;
    const paths = asStringArray(args.path);
    if (paths.length === 0) return textResult('check_migrations needs a "path" argument.', true);

    const options: Options = {
      ...DEFAULT_OPTIONS,
      paths,
      url: (args.url as string | undefined) ?? defaultUrl ?? process.env.MGUARD_URL ?? process.env.MYSQL_URL ?? process.env.DATABASE_URL,
      offline: args.offline === true || (!args.url && !defaultUrl && !process.env.MGUARD_URL && !process.env.MYSQL_URL && !process.env.DATABASE_URL),
      longTxnSeconds: typeof args.long_txn_seconds === 'number' ? args.long_txn_seconds : DEFAULT_OPTIONS.longTxnSeconds,
      bigTableRows: typeof args.big_table_rows === 'number' ? args.big_table_rows : DEFAULT_OPTIONS.bigTableRows,
      failOn: (args.fail_on as Options['failOn']) ?? DEFAULT_OPTIONS.failOn,
    };

    try {
      const report = await runCheck(options, VERSION);
      const text = args.format === 'json'
        ? renderJson(report)
        : renderText(report, { color: false, cwd: process.cwd() });
      return textResult(text);
    } catch (error) {
      return textResult(`mguard could not run: ${(error as Error).message}`, true);
    }
  };

  const handle = async (request: RpcRequest): Promise<unknown | null> => {
    switch (request.method) {
      case 'initialize':
        return {
          jsonrpc: '2.0',
          id: request.id ?? null,
          result: {
            protocolVersion: (request.params?.protocolVersion as string) ?? '2024-11-05',
            capabilities: { tools: {} },
            serverInfo: { name: TOOL_NAME, version: VERSION },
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

  const rl = readline.createInterface({ input: process.stdin });
  let queue: Promise<void> = Promise.resolve();

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    queue = queue.then(async () => {
      let request: RpcRequest;
      try {
        request = JSON.parse(trimmed) as RpcRequest;
      } catch {
        send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
        return;
      }
      try {
        const response = await handle(request);
        if (response) send(response);
      } catch (error) {
        send({
          jsonrpc: '2.0',
          id: request.id ?? null,
          error: { code: -32603, message: (error as Error).message },
        });
      }
    });
  });

  await new Promise<void>((resolve) => {
    rl.on('close', () => {
      queue.finally(() => resolve());
    });
  });
}

export type { Report };
