import { describe, it, expect } from 'vitest';
import pino from 'pino';

import databaseModule, { guardSelect, guardWrite } from '../index.js';
import { ToolRegistrar } from '../../../src/tool-registry.js';
import { RateLimiter } from '../../../src/utils/rate-limiter.js';
import { EventBus } from '../../../src/utils/event-bus.js';
import type { SharedServices } from '../../../src/types.js';

const silent = pino({ level: 'silent' });
const ctx = { client: { id: 'c', role: 'admin' }, toolName: '', module: 'database', startedAt: 0 };

function makeServices(): SharedServices {
  return {
    logger: silent,
    config: {} as never,
    secrets: {} as never,
    rateLimiter: new RateLimiter({ default: { requestsPerMinute: 600, burst: 60 }, modules: {} }),
    eventBus: new EventBus(silent),
    httpClient: {} as never,
    registry: () => [],
  };
}

async function setup(allowWrites = false) {
  const services = makeServices();
  const registrar = new ToolRegistrar({
    module: 'database',
    logger: silent,
    rateLimiter: services.rateLimiter,
  });
  await databaseModule.register(
    registrar,
    {
      enabled: true,
      connections: [
        { name: 'mem', driver: 'sqlite', file: ':memory:', allowWrites, maxRows: 500 },
      ],
    },
    services,
  );
  return registrar.tools;
}

describe('database guards', () => {
  it('guardSelect rejects writes', () => {
    expect(guardSelect('INSERT INTO x VALUES (1)').ok).toBe(false);
    expect(guardSelect('UPDATE x SET y=1').ok).toBe(false);
    expect(guardSelect('DELETE FROM x').ok).toBe(false);
  });

  it('guardSelect rejects DROP/TRUNCATE/ALTER', () => {
    expect(guardSelect('DROP TABLE x').ok).toBe(false);
    expect(guardSelect('TRUNCATE x').ok).toBe(false);
    expect(guardSelect('ALTER TABLE x ADD COLUMN y INT').ok).toBe(false);
  });

  it('guardSelect accepts SELECT and WITH', () => {
    expect(guardSelect('SELECT 1').ok).toBe(true);
    expect(guardSelect('WITH t AS (SELECT 1) SELECT * FROM t').ok).toBe(true);
  });

  it('guardSelect rejects multi-statement', () => {
    expect(guardSelect('SELECT 1; SELECT 2').ok).toBe(false);
  });

  it('guardWrite enforces WHERE for UPDATE/DELETE', () => {
    expect(guardWrite('UPDATE x SET y=1', 'update', true).ok).toBe(false);
    expect(guardWrite('UPDATE x SET y=1 WHERE id=1', 'update', true).ok).toBe(true);
    expect(guardWrite('DELETE FROM x', 'delete', true).ok).toBe(false);
    expect(guardWrite('DELETE FROM x WHERE id=1', 'delete', true).ok).toBe(true);
  });

  it('guardWrite rejects mismatched verb', () => {
    expect(guardWrite('SELECT 1', 'insert', false).ok).toBe(false);
  });
});

describe('database module (sqlite, in-memory)', () => {
  it('list_connections shows config', async () => {
    const tools = await setup();
    const tool = tools.find((t) => t.name === 'database.list_connections')!;
    const result = await tool.handler({}, ctx);
    expect(result.success).toBe(true);
  });

  it('query runs a SELECT against sqlite', async () => {
    const tools = await setup();
    const tool = tools.find((t) => t.name === 'database.query')!;
    const result = await tool.handler(
      { connection: 'mem', sql: 'SELECT 1 as one, ? as two', params: ['hi'] },
      ctx,
    );
    expect(result.success).toBe(true);
    if (result.success) {
      expect((result.data as { rows: unknown[] }).rows[0]).toEqual({ one: 1, two: 'hi' });
    }
  });

  it('query rejects DROP', async () => {
    const tools = await setup();
    const tool = tools.find((t) => t.name === 'database.query')!;
    const result = await tool.handler({ connection: 'mem', sql: 'DROP TABLE x' }, ctx);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('STATEMENT_REJECTED');
  });

  it('insert rejected when allowWrites=false', async () => {
    const tools = await setup(false);
    const tool = tools.find((t) => t.name === 'database.insert')!;
    const result = await tool.handler(
      { connection: 'mem', sql: 'INSERT INTO x VALUES (?)', params: [1], confirm: true },
      ctx,
    );
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('WRITES_DISABLED');
  });

  it('update without WHERE rejected even with allowWrites=true', async () => {
    const tools = await setup(true);
    const tool = tools.find((t) => t.name === 'database.update')!;
    const result = await tool.handler(
      { connection: 'mem', sql: 'UPDATE x SET y=1', params: [], confirm: true },
      ctx,
    );
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('STATEMENT_REJECTED');
  });

  it('insert without confirm rejected', async () => {
    const tools = await setup(true);
    const tool = tools.find((t) => t.name === 'database.insert')!;
    const result = await tool.handler(
      { connection: 'mem', sql: 'INSERT INTO x VALUES (?)', params: [1], confirm: false },
      ctx,
    );
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('CONFIRM_REQUIRED');
  });

  it('list_tables returns empty array on a fresh sqlite db', async () => {
    const tools = await setup();
    const tool = tools.find((t) => t.name === 'database.list_tables')!;
    const result = await tool.handler({ connection: 'mem' }, ctx);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(Array.isArray((result.data as { tables: unknown[] }).tables)).toBe(true);
    }
  });

  it('describe_table rejects invalid table names', async () => {
    const tools = await setup();
    const tool = tools.find((t) => t.name === 'database.describe_table')!;
    const result = await tool.handler({ connection: 'mem', table: 'foo; DROP TABLE bar' }, ctx);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('BAD_INPUT');
  });
});
