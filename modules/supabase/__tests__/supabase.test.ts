import { describe, it, expect, vi, beforeEach } from 'vitest';
import pino from 'pino';

const queryBuilder = {
  select: vi.fn(),
  insert: vi.fn(),
  eq: vi.fn(),
  order: vi.fn(),
  limit: vi.fn(),
  match: vi.fn(),
};

const storage = {
  from: vi.fn(),
};

vi.mock('@supabase/supabase-js', () => ({
  createClient: vi.fn().mockImplementation(() => ({
    from: vi.fn(() => queryBuilder),
    storage,
  })),
}));

import supabaseModule from '../index.js';
import { ToolRegistrar } from '../../../src/tool-registry.js';
import { RateLimiter } from '../../../src/utils/rate-limiter.js';
import { EventBus } from '../../../src/utils/event-bus.js';
import type { SharedServices } from '../../../src/types.js';

const silent = pino({ level: 'silent' });
const ctx = { client: { id: 'c', role: 'admin' }, toolName: '', module: 'supabase', startedAt: 0 };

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

async function setup(defaultBucket?: string) {
  const services = makeServices();
  const registrar = new ToolRegistrar({
    module: 'supabase',
    logger: silent,
    rateLimiter: services.rateLimiter,
  });
  await supabaseModule.register(
    registrar,
    {
      enabled: true,
      url: 'https://test.supabase.co',
      serviceRoleKey: 'svc',
      defaultBucket,
      maxRows: 500,
    },
    services,
  );
  return registrar.tools;
}

beforeEach(() => {
  for (const fn of [queryBuilder.select, queryBuilder.insert, queryBuilder.eq, queryBuilder.order, queryBuilder.limit, queryBuilder.match, storage.from]) {
    fn.mockReset();
  }
  queryBuilder.eq.mockReturnValue(queryBuilder);
  queryBuilder.order.mockReturnValue(queryBuilder);
  queryBuilder.limit.mockReturnValue(Promise.resolve({ data: [{ id: 1 }], error: null, count: 1 }));
  queryBuilder.select.mockReturnValue(queryBuilder);
});

describe('supabase module', () => {
  it('query returns rows', async () => {
    const tools = await setup();
    const tool = tools.find((t) => t.name === 'supabase.query')!;
    const result = await tool.handler({ table: 't' }, ctx);
    expect(result.success).toBe(true);
    if (result.success) {
      expect((result.data as { count: number }).count).toBe(1);
    }
  });

  it('insert without confirm rejected', async () => {
    const tools = await setup();
    const tool = tools.find((t) => t.name === 'supabase.insert')!;
    const result = await tool.handler({ table: 't', rows: { a: 1 }, confirm: false }, ctx);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('CONFIRM_REQUIRED');
  });

  it('insert with confirm calls supabase', async () => {
    queryBuilder.insert.mockReturnValue({
      select: vi.fn().mockResolvedValue({ data: [{ id: 1 }], error: null }),
    });
    const tools = await setup();
    const tool = tools.find((t) => t.name === 'supabase.insert')!;
    const result = await tool.handler({ table: 't', rows: { a: 1 }, confirm: true }, ctx);
    expect(result.success).toBe(true);
    if (result.success) {
      expect((result.data as { inserted: number }).inserted).toBe(1);
    }
  });

  it('storage_list rejects when no bucket', async () => {
    const tools = await setup();
    const tool = tools.find((t) => t.name === 'supabase.storage_list')!;
    const result = await tool.handler({}, ctx);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('BUCKET_REQUIRED');
  });

  it('storage_upload requires confirm', async () => {
    const tools = await setup('default-bucket');
    const tool = tools.find((t) => t.name === 'supabase.storage_upload')!;
    const result = await tool.handler(
      { path: 'a.txt', contentText: 'hi', confirm: false },
      ctx,
    );
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('CONFIRM_REQUIRED');
  });

  it('storage_upload requires content', async () => {
    const tools = await setup('default-bucket');
    const tool = tools.find((t) => t.name === 'supabase.storage_upload')!;
    const result = await tool.handler({ path: 'a.txt', confirm: true }, ctx);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('BAD_INPUT');
  });
});
