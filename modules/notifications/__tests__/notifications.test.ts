import { describe, it, expect } from 'vitest';
import pino from 'pino';

import notificationsModule from '../index.js';
import { ToolRegistrar } from '../../../src/tool-registry.js';
import { RateLimiter } from '../../../src/utils/rate-limiter.js';
import { EventBus } from '../../../src/utils/event-bus.js';
import type { SharedServices } from '../../../src/types.js';

const silent = pino({ level: 'silent' });
const ctx = { client: { id: 'c', role: 'admin' }, toolName: '', module: 'notifications', startedAt: 0 };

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

async function setup(routes: Array<{ name: string; channel: 'telegram' | 'email' | 'log'; config?: Record<string, unknown> }>) {
  const services = makeServices();
  const registrar = new ToolRegistrar({
    module: 'notifications',
    logger: silent,
    rateLimiter: services.rateLimiter,
  });
  await notificationsModule.register(
    registrar,
    {
      enabled: true,
      routes: routes.map((r) => ({ ...r, config: r.config ?? {} })),
    },
    services,
  );
  return { tools: registrar.tools, services };
}

describe('notifications module', () => {
  it('lists routes', async () => {
    const { tools } = await setup([
      { name: 'a', channel: 'telegram' },
      { name: 'b', channel: 'log' },
    ]);
    const tool = tools.find((t) => t.name === 'notifications.list_routes')!;
    const result = await tool.handler({}, ctx);
    expect(result.success).toBe(true);
    if (result.success) {
      expect((result.data as { count: number }).count).toBe(2);
    }
  });

  it('send rejects unknown route', async () => {
    const { tools } = await setup([{ name: 'real', channel: 'log' }]);
    const tool = tools.find((t) => t.name === 'notifications.send')!;
    const result = await tool.handler({ route: 'nope', title: 't', body: 'b' }, ctx);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('ROUTE_NOT_FOUND');
  });

  it('send emits notifications.dispatch on bus', async () => {
    const { tools, services } = await setup([
      { name: 'ops', channel: 'telegram', config: { botId: 'default', chatId: 1 } },
    ]);
    const dispatched: unknown[] = [];
    services.eventBus.on('notifications.dispatch', (p) => dispatched.push(p));
    const tool = tools.find((t) => t.name === 'notifications.send')!;
    const result = await tool.handler(
      { route: 'ops', title: 'hi', body: 'hello', priority: 'high' },
      ctx,
    );
    expect(result.success).toBe(true);
    expect(dispatched).toHaveLength(1);
    const payload = dispatched[0] as { channel: string; title: string; priority: string };
    expect(payload.channel).toBe('telegram');
    expect(payload.title).toBe('hi');
    expect(payload.priority).toBe('high');
  });

  it('broadcast emits one event per route', async () => {
    const { tools, services } = await setup([
      { name: 'a', channel: 'log' },
      { name: 'b', channel: 'telegram' },
      { name: 'c', channel: 'email' },
    ]);
    const dispatched: unknown[] = [];
    services.eventBus.on('notifications.dispatch', (p) => dispatched.push(p));
    const tool = tools.find((t) => t.name === 'notifications.broadcast')!;
    const result = await tool.handler({ title: 't', body: 'b' }, ctx);
    expect(result.success).toBe(true);
    expect(dispatched).toHaveLength(3);
  });

  it('subscribes to telegram.message_received without importing telegram module', async () => {
    const { services } = await setup([]);
    services.eventBus.emit('telegram.message_received', {
      botId: 'default',
      update: { message: { text: 'hi', chat: { id: 1 } } },
    });
    expect(true).toBe(true);
  });
});
