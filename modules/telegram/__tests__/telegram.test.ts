import { describe, it, expect, vi } from 'vitest';
import pino from 'pino';

import telegramModule from '../index.js';
import { ToolRegistrar } from '../../../src/tool-registry.js';
import { RateLimiter } from '../../../src/utils/rate-limiter.js';
import { EventBus } from '../../../src/utils/event-bus.js';
import { HttpClient } from '../../../src/utils/http-client.js';
import type { SharedServices } from '../../../src/types.js';

const silent = pino({ level: 'silent' });
const ctx = { client: { id: 'c', role: 'admin' }, toolName: '', module: 'telegram', startedAt: 0 };

interface MockHttp extends HttpClient {
  request: HttpClient['request'];
}

function makeServices(httpResponses: Array<{ ok: boolean; result?: unknown; description?: string }>) {
  const http = new HttpClient(silent) as MockHttp;
  const calls: Array<{ url: string; body: unknown }> = [];
  vi.spyOn(http, 'request').mockImplementation(async (url, opts) => {
    calls.push({ url, body: opts?.body });
    const next = httpResponses.shift() ?? { ok: true, result: {} };
    return {
      status: 200,
      ok: true,
      headers: {},
      data: next as never,
      raw: '',
    };
  });

  const services: SharedServices = {
    logger: silent,
    config: {} as never,
    secrets: {} as never,
    rateLimiter: new RateLimiter({ default: { requestsPerMinute: 600, burst: 60 }, modules: {} }),
    eventBus: new EventBus(silent),
    httpClient: http,
    registry: () => [],
  };
  return { services, calls };
}

async function setup(httpResponses: Array<{ ok: boolean; result?: unknown; description?: string }>) {
  const { services, calls } = makeServices(httpResponses);
  const registrar = new ToolRegistrar({
    module: 'telegram',
    logger: silent,
    rateLimiter: services.rateLimiter,
  });
  await telegramModule.register(
    registrar,
    {
      enabled: true,
      apiBase: 'https://api.test.local',
      pollUpdates: false,
      pollIntervalMs: 5000,
      bots: [
        { id: 'default', token: 'tok-default', defaultChatId: 12345 },
        { id: 'atlas', token: 'tok-atlas' },
      ],
    },
    services,
  );
  return { tools: registrar.tools, services, calls };
}

describe('telegram module', () => {
  it('lists configured bots', async () => {
    const { tools } = await setup([]);
    const tool = tools.find((t) => t.name === 'telegram.list_bots')!;
    const result = await tool.handler({}, ctx);
    expect(result.success).toBe(true);
    if (result.success) {
      expect((result.data as { count: number }).count).toBe(2);
    }
  });

  it('send_message uses default bot and defaultChatId', async () => {
    const { tools, calls } = await setup([{ ok: true, result: { message_id: 99 } }]);
    const tool = tools.find((t) => t.name === 'telegram.send_message')!;
    const result = await tool.handler({ text: 'hi' }, ctx);
    expect(result.success).toBe(true);
    if (result.success) {
      expect((result.data as { messageId: number }).messageId).toBe(99);
    }
    expect(calls[0]?.url).toContain('/bottok-default/sendMessage');
    expect((calls[0]?.body as { chat_id: number }).chat_id).toBe(12345);
  });

  it('send_message rejects unknown botId', async () => {
    const { tools } = await setup([]);
    const tool = tools.find((t) => t.name === 'telegram.send_message')!;
    const result = await tool.handler({ botId: 'ghost', text: 'hi' }, ctx);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('BOT_NOT_FOUND');
  });

  it('send_message requires chatId when bot has none', async () => {
    const { tools } = await setup([]);
    const tool = tools.find((t) => t.name === 'telegram.send_message')!;
    const result = await tool.handler({ botId: 'atlas', text: 'hi' }, ctx);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('CHAT_ID_REQUIRED');
  });

  it('reports failure when telegram api returns ok=false', async () => {
    const { tools } = await setup([{ ok: false, description: 'Bad Request: chat not found' }]);
    const tool = tools.find((t) => t.name === 'telegram.send_message')!;
    const result = await tool.handler({ text: 'hi' }, ctx);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toMatch(/chat not found/);
  });

  it('get_updates emits telegram.message_received for each message', async () => {
    const { tools, services } = await setup([
      {
        ok: true,
        result: [
          {
            update_id: 1,
            message: { message_id: 10, chat: { id: 1, type: 'private' }, date: 0, text: 'hi' },
          },
          { update_id: 2, message: { message_id: 11, chat: { id: 1, type: 'private' }, date: 0, text: 'two' } },
        ],
      },
    ]);
    const events: unknown[] = [];
    services.eventBus.on('telegram.message_received', (p) => events.push(p));
    const tool = tools.find((t) => t.name === 'telegram.get_updates')!;
    const result = await tool.handler({}, ctx);
    expect(result.success).toBe(true);
    expect(events.length).toBe(2);
  });

  it('set_webhook requires confirm', async () => {
    const { tools } = await setup([]);
    const tool = tools.find((t) => t.name === 'telegram.set_webhook')!;
    const result = await tool.handler({ url: 'https://example.com', confirm: false }, ctx);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('CONFIRM_REQUIRED');
  });
});
