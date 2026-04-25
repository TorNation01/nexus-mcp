import { describe, it, expect } from 'vitest';
import pino from 'pino';

import memoryModule from '../index.js';
import { ToolRegistrar } from '../../../src/tool-registry.js';
import { RateLimiter } from '../../../src/utils/rate-limiter.js';
import { EventBus } from '../../../src/utils/event-bus.js';
import type { SharedServices } from '../../../src/types.js';

const silent = pino({ level: 'silent' });
const ctxFor = (id: string) => ({ client: { id, role: 'admin' }, toolName: '', module: 'memory', startedAt: 0 });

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

async function setup(maxValueBytes = 64 * 1024) {
  const services = makeServices();
  const registrar = new ToolRegistrar({
    module: 'memory',
    logger: silent,
    rateLimiter: services.rateLimiter,
  });
  await memoryModule.register(
    registrar,
    {
      enabled: true,
      file: ':memory:',
      defaultNamespace: 'shared',
      maxValueBytes,
    },
    services,
  );
  return registrar.tools;
}

describe('memory module', () => {
  it('store + recall roundtrip', async () => {
    const tools = await setup();
    const store = tools.find((t) => t.name === 'memory.store')!;
    const recall = tools.find((t) => t.name === 'memory.recall')!;
    await store.handler({ key: 'k1', value: 'hello', tags: ['a'] }, ctxFor('writer'));
    const result = await recall.handler({ key: 'k1' }, ctxFor('reader'));
    expect(result.success).toBe(true);
    if (result.success) {
      const row = result.data as { value: string; created_by: string };
      expect(row.value).toBe('hello');
      expect(row.created_by).toBe('writer');
    }
  });

  it('recall reports NOT_FOUND for missing key', async () => {
    const tools = await setup();
    const recall = tools.find((t) => t.name === 'memory.recall')!;
    const result = await recall.handler({ key: 'absent' }, ctxFor('a'));
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('NOT_FOUND');
  });

  it('store rejects values larger than maxValueBytes', async () => {
    const tools = await setup(8);
    const store = tools.find((t) => t.name === 'memory.store')!;
    const result = await store.handler({ key: 'k', value: 'this-is-too-long' }, ctxFor('a'));
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('TOO_LARGE');
  });

  it('list filters by tag and contains', async () => {
    const tools = await setup();
    const store = tools.find((t) => t.name === 'memory.store')!;
    const list = tools.find((t) => t.name === 'memory.list')!;
    await store.handler({ key: 'a', value: 'apple pie', tags: ['food'] }, ctxFor('w'));
    await store.handler({ key: 'b', value: 'database', tags: ['tech'] }, ctxFor('w'));
    const tagResult = await list.handler({ tag: 'food' }, ctxFor('w'));
    expect(tagResult.success).toBe(true);
    if (tagResult.success) {
      expect((tagResult.data as { count: number }).count).toBe(1);
    }
    const containsResult = await list.handler({ contains: 'data' }, ctxFor('w'));
    expect(containsResult.success).toBe(true);
    if (containsResult.success) {
      expect((containsResult.data as { count: number }).count).toBe(1);
    }
  });

  it('forget without confirm rejected', async () => {
    const tools = await setup();
    const store = tools.find((t) => t.name === 'memory.store')!;
    const forget = tools.find((t) => t.name === 'memory.forget')!;
    await store.handler({ key: 'k', value: 'v' }, ctxFor('w'));
    const result = await forget.handler({ key: 'k', confirm: false }, ctxFor('w'));
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('CONFIRM_REQUIRED');
  });

  it('forget with confirm deletes', async () => {
    const tools = await setup();
    const store = tools.find((t) => t.name === 'memory.store')!;
    const forget = tools.find((t) => t.name === 'memory.forget')!;
    const recall = tools.find((t) => t.name === 'memory.recall')!;
    await store.handler({ key: 'k', value: 'v' }, ctxFor('w'));
    await forget.handler({ key: 'k', confirm: true }, ctxFor('w'));
    const result = await recall.handler({ key: 'k' }, ctxFor('w'));
    expect(result.success).toBe(false);
  });
});
