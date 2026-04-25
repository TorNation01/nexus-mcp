import { z } from 'zod';

import type { NexusModule } from '../../src/types.js';
import { ok, fail } from '../../src/types.js';

const ConnectionSchema = z.discriminatedUnion('driver', [
  z.object({
    name: z.string().describe('Logical connection name used by callers.'),
    driver: z.literal('postgres'),
    url: z.string().describe('postgres:// connection string.'),
    allowWrites: z.boolean().default(false),
    statementTimeoutMs: z.number().int().positive().default(15_000),
    maxRows: z.number().int().positive().default(500),
  }),
  z.object({
    name: z.string(),
    driver: z.literal('sqlite'),
    file: z.string().describe('Path to the .sqlite file. Use :memory: for in-memory.'),
    allowWrites: z.boolean().default(false),
    maxRows: z.number().int().positive().default(500),
  }),
]);

const ConfigSchema = z.object({
  enabled: z.boolean().optional().default(true),
  connections: z.array(ConnectionSchema).default([]),
});

type Config = z.infer<typeof ConfigSchema>;
type Connection = z.infer<typeof ConnectionSchema>;

interface DriverHandle {
  conn: Connection;
  query: (sql: string, params: unknown[]) => Promise<{ rows: unknown[]; rowCount: number }>;
  close: () => Promise<void>;
}

const DESTRUCTIVE = /\b(DROP|TRUNCATE|ALTER|GRANT|REVOKE|CREATE|VACUUM|REINDEX)\b/i;
const WRITE = /^\s*(INSERT|UPDATE|DELETE|MERGE|UPSERT)\b/i;
const READ = /^\s*(SELECT|WITH|EXPLAIN|SHOW|PRAGMA)\b/i;

const databaseModule: NexusModule<Config> = {
  name: 'database',
  version: '1.0.0',
  description:
    'Multi-connection SQL gateway. Postgres + SQLite. SELECT-only by default; INSERT/UPDATE/DELETE require allowWrites=true on the connection AND confirm=true on the call AND a WHERE clause for UPDATE/DELETE. DROP/TRUNCATE/ALTER are always rejected.',
  configSchema: ConfigSchema,

  register(server, config, services) {
    const log = services.logger.child({ module: 'database' });
    const handles = new Map<string, Promise<DriverHandle>>();

    const getHandle = async (name: string): Promise<DriverHandle> => {
      const cached = handles.get(name);
      if (cached) return cached;
      const conn = config.connections.find((c) => c.name === name);
      if (!conn) throw new Error(`unknown connection "${name}"`);
      const handle = openConnection(conn);
      handles.set(name, handle);
      return handle;
    };

    server.tool(
      'database.list_connections',
      'List configured database connections (name, driver, allowWrites).',
      {},
      async () =>
        ok(
          config.connections.map((c) => ({
            name: c.name,
            driver: c.driver,
            allowWrites: c.allowWrites,
          })),
        ),
    );

    server.tool(
      'database.list_tables',
      'List tables in a connection. Postgres: information_schema.tables (current schema). SQLite: sqlite_master.',
      { connection: z.string() },
      async (input) => {
        try {
          const params = input as { connection: string };
          const handle = await getHandle(params.connection);
          const sql = handle.conn.driver === 'postgres'
            ? "SELECT table_schema, table_name FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','information_schema') ORDER BY table_schema, table_name"
            : "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name";
          const result = await handle.query(sql, []);
          return ok({ connection: params.connection, tables: result.rows });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'database.describe_table',
      'Describe a table\'s columns.',
      { connection: z.string(), table: z.string() },
      async (input) => {
        try {
          const params = input as { connection: string; table: string };
          const handle = await getHandle(params.connection);
          if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(params.table)) {
            return fail('invalid table name', 'BAD_INPUT');
          }
          if (handle.conn.driver === 'postgres') {
            const result = await handle.query(
              'SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_name=$1 ORDER BY ordinal_position',
              [params.table],
            );
            return ok({ connection: params.connection, table: params.table, columns: result.rows });
          }
          const result = await handle.query(`PRAGMA table_info(${params.table})`, []);
          return ok({ connection: params.connection, table: params.table, columns: result.rows });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'database.query',
      'Run a parameterized SELECT (or WITH/EXPLAIN/SHOW/PRAGMA) statement. Always uses positional params. Result row count is capped at maxRows.',
      {
        connection: z.string(),
        sql: z.string().min(1),
        params: z.array(z.unknown()).optional().default([]),
        limit: z.number().int().positive().max(10_000).optional(),
      },
      async (input) => {
        try {
          const params = input as { connection: string; sql: string; params?: unknown[]; limit?: number };
          const handle = await getHandle(params.connection);
          const guard = guardSelect(params.sql);
          if (!guard.ok) return fail(guard.error, 'STATEMENT_REJECTED');
          const limit = Math.min(params.limit ?? handle.conn.maxRows, handle.conn.maxRows);
          const result = await handle.query(params.sql, params.params ?? []);
          const trimmed = result.rows.slice(0, limit);
          log.info(
            { connection: params.connection, rows: result.rows.length, returned: trimmed.length },
            'query executed',
          );
          return ok({
            connection: params.connection,
            rowCount: result.rowCount,
            returned: trimmed.length,
            truncated: result.rows.length > trimmed.length,
            rows: trimmed,
          });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    const writeTool = (
      name: 'insert' | 'update' | 'delete',
      requireWhere: boolean,
    ): void => {
      server.tool(
        `database.${name}`,
        `Run a parameterized ${name.toUpperCase()} statement. Requires connection.allowWrites=true and confirm=true.${
          requireWhere ? ' Statement MUST contain a WHERE clause.' : ''
        }`,
        {
          connection: z.string(),
          sql: z.string().min(1),
          params: z.array(z.unknown()).optional().default([]),
          confirm: z.boolean(),
        },
        async (input) => {
          try {
            const p = input as { connection: string; sql: string; params?: unknown[]; confirm: boolean };
            if (p.confirm !== true) return fail('confirm=true required', 'CONFIRM_REQUIRED');
            const handle = await getHandle(p.connection);
            if (!handle.conn.allowWrites) {
              return fail(`connection "${p.connection}" is read-only`, 'WRITES_DISABLED');
            }
            const guard = guardWrite(p.sql, name, requireWhere);
            if (!guard.ok) return fail(guard.error, 'STATEMENT_REJECTED');
            const result = await handle.query(p.sql, p.params ?? []);
            log.info({ connection: p.connection, op: name, rowCount: result.rowCount }, 'write executed');
            return ok({ connection: p.connection, rowCount: result.rowCount });
          } catch (error) {
            return fail(toMessage(error));
          }
        },
      );
    };
    writeTool('insert', false);
    writeTool('update', true);
    writeTool('delete', true);
  },

  async healthCheck() {
    return { healthy: true };
  },
};

function guardSelect(sql: string): { ok: true } | { ok: false; error: string } {
  if (DESTRUCTIVE.test(sql)) return { ok: false, error: 'destructive keyword rejected' };
  if (WRITE.test(sql)) return { ok: false, error: 'use database.insert/update/delete for write statements' };
  if (!READ.test(sql)) return { ok: false, error: 'only SELECT/WITH/EXPLAIN/SHOW/PRAGMA allowed in database.query' };
  if (containsMultipleStatements(sql)) return { ok: false, error: 'multiple statements not allowed' };
  return { ok: true };
}

function guardWrite(
  sql: string,
  expected: 'insert' | 'update' | 'delete',
  requireWhere: boolean,
): { ok: true } | { ok: false; error: string } {
  if (DESTRUCTIVE.test(sql)) return { ok: false, error: 'destructive keyword rejected' };
  const re = new RegExp(`^\\s*${expected}\\b`, 'i');
  if (!re.test(sql)) return { ok: false, error: `expected ${expected.toUpperCase()} statement` };
  if (containsMultipleStatements(sql)) return { ok: false, error: 'multiple statements not allowed' };
  if (requireWhere && !/\bWHERE\b/i.test(sql)) {
    return { ok: false, error: `${expected.toUpperCase()} requires a WHERE clause` };
  }
  return { ok: true };
}

function containsMultipleStatements(sql: string): boolean {
  const stripped = sql.replace(/--.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const semis = stripped.split(';').filter((s) => s.trim().length > 0);
  return semis.length > 1;
}

async function openConnection(conn: Connection): Promise<DriverHandle> {
  if (conn.driver === 'postgres') {
    const { default: pgMod } = await import('pg');
    const { Pool } = pgMod as unknown as { Pool: typeof import('pg').Pool };
    const pool = new Pool({
      connectionString: conn.url,
      statement_timeout: conn.statementTimeoutMs,
    });
    return {
      conn,
      query: async (sql, params) => {
        const r = await pool.query(sql, params as unknown[]);
        return { rows: r.rows as unknown[], rowCount: r.rowCount ?? 0 };
      },
      close: async () => pool.end(),
    };
  }

  const { default: BetterSqlite3 } = await import('better-sqlite3');
  const db = new BetterSqlite3(conn.file);
  return {
    conn,
    query: async (sql, params) => {
      const stmt = db.prepare(sql);
      if (stmt.reader) {
        const rows = stmt.all(...(params as unknown[])) as unknown[];
        return { rows, rowCount: rows.length };
      }
      const info = stmt.run(...(params as unknown[]));
      return { rows: [], rowCount: info.changes };
    },
    close: async () => {
      db.close();
    },
  };
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export default databaseModule;
export { databaseModule, guardSelect, guardWrite };
