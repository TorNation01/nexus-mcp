import { z } from 'zod';
import { mkdir } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';

import type { NexusModule } from '../../src/types.js';
import { ok, fail } from '../../src/types.js';

const ConfigSchema = z.object({
  enabled: z.boolean().optional().default(true),
  file: z.string().describe('Path to the SQLite store. Will be created if missing.'),
  defaultNamespace: z.string().default('shared'),
  maxValueBytes: z.number().int().positive().default(64 * 1024),
});

type Config = z.infer<typeof ConfigSchema>;

interface Db {
  exec: (sql: string) => void;
  prepare: (sql: string) => {
    all: (...params: unknown[]) => unknown[];
    get: (...params: unknown[]) => unknown;
    run: (...params: unknown[]) => { changes: number };
  };
  close: () => void;
}

const memoryModule: NexusModule<Config> = {
  name: 'memory',
  version: '1.0.0',
  description:
    'Shared cross-agent knowledge store. Any agent can store/recall/list/forget. Backed by a single SQLite file.',
  configSchema: ConfigSchema,

  register(server, config, services) {
    const log = services.logger.child({ module: 'memory' });
    let dbPromise: Promise<Db> | null = null;

    const getDb = async (): Promise<Db> => {
      if (!dbPromise) {
        dbPromise = (async () => {
          const inMemory = config.file === ':memory:';
          const file = inMemory
            ? ':memory:'
            : isAbsolute(config.file)
              ? config.file
              : resolve(process.cwd(), config.file);
          if (!inMemory) await mkdir(dirname(file), { recursive: true });
          const { default: BetterSqlite3 } = await import('better-sqlite3');
          const db = new BetterSqlite3(file) as unknown as Db;
          db.exec(`
            CREATE TABLE IF NOT EXISTS memory (
              namespace TEXT NOT NULL,
              key TEXT NOT NULL,
              value TEXT NOT NULL,
              tags TEXT NOT NULL DEFAULT '',
              created_by TEXT NOT NULL DEFAULT '',
              created_at TEXT NOT NULL DEFAULT (datetime('now')),
              updated_at TEXT NOT NULL DEFAULT (datetime('now')),
              PRIMARY KEY (namespace, key)
            );
            CREATE INDEX IF NOT EXISTS memory_tags ON memory(tags);
          `);
          return db;
        })();
      }
      return dbPromise;
    };

    server.tool(
      'memory.store',
      'Store (or replace) a value under namespace + key. Tags are comma-separated.',
      {
        key: z.string().min(1),
        value: z.string().min(1),
        namespace: z.string().optional(),
        tags: z.array(z.string()).optional().default([]),
      },
      async (input, ctx) => {
        try {
          const params = input as { key: string; value: string; namespace?: string; tags?: string[] };
          if (Buffer.byteLength(params.value, 'utf8') > config.maxValueBytes) {
            return fail(`value exceeds maxValueBytes (${config.maxValueBytes})`, 'TOO_LARGE');
          }
          const ns = params.namespace ?? config.defaultNamespace;
          const tags = (params.tags ?? []).join(',');
          const db = await getDb();
          db.prepare(
            `INSERT INTO memory (namespace, key, value, tags, created_by) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(namespace, key) DO UPDATE SET
               value=excluded.value, tags=excluded.tags, updated_at=datetime('now')`,
          ).run(ns, params.key, params.value, tags, ctx.client.id);
          log.info({ namespace: ns, key: params.key, by: ctx.client.id }, 'memory stored');
          return ok({ namespace: ns, key: params.key, stored: true });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'memory.recall',
      'Read a single key from a namespace.',
      { key: z.string().min(1), namespace: z.string().optional() },
      async (input) => {
        try {
          const params = input as { key: string; namespace?: string };
          const ns = params.namespace ?? config.defaultNamespace;
          const db = await getDb();
          const row = db
            .prepare('SELECT namespace, key, value, tags, created_by, created_at, updated_at FROM memory WHERE namespace=? AND key=?')
            .get(ns, params.key) as Record<string, unknown> | undefined;
          if (!row) return fail(`no entry for ${ns}/${params.key}`, 'NOT_FOUND');
          return ok(row);
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'memory.list',
      'List entries in a namespace. Optional tag and substring filters.',
      {
        namespace: z.string().optional(),
        tag: z.string().optional(),
        contains: z.string().optional().describe('Substring match against key or value.'),
        limit: z.number().int().positive().max(500).optional().default(100),
      },
      async (input) => {
        try {
          const params = input as { namespace?: string; tag?: string; contains?: string; limit?: number };
          const ns = params.namespace ?? config.defaultNamespace;
          const db = await getDb();
          const where: string[] = ['namespace=?'];
          const args: unknown[] = [ns];
          if (params.tag) {
            where.push('tags LIKE ?');
            args.push(`%${params.tag}%`);
          }
          if (params.contains) {
            where.push('(key LIKE ? OR value LIKE ?)');
            args.push(`%${params.contains}%`, `%${params.contains}%`);
          }
          const sql = `SELECT namespace, key, tags, created_by, updated_at FROM memory WHERE ${where.join(' AND ')} ORDER BY updated_at DESC LIMIT ?`;
          args.push(params.limit ?? 100);
          const rows = db.prepare(sql).all(...args) as Array<Record<string, unknown>>;
          return ok({ namespace: ns, count: rows.length, entries: rows });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'memory.forget',
      'Delete a single key from a namespace. Requires confirm=true.',
      {
        key: z.string().min(1),
        namespace: z.string().optional(),
        confirm: z.boolean(),
      },
      async (input, ctx) => {
        try {
          const params = input as { key: string; namespace?: string; confirm: boolean };
          if (params.confirm !== true) return fail('confirm=true required', 'CONFIRM_REQUIRED');
          const ns = params.namespace ?? config.defaultNamespace;
          const db = await getDb();
          const info = db
            .prepare('DELETE FROM memory WHERE namespace=? AND key=?')
            .run(ns, params.key);
          log.info({ namespace: ns, key: params.key, by: ctx.client.id }, 'memory forgotten');
          return ok({ namespace: ns, key: params.key, deleted: info.changes === 1 });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );
  },

  async healthCheck() {
    return { healthy: true };
  },
};

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export default memoryModule;
export { memoryModule };
