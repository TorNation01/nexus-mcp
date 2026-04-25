import { describe, it, expect, vi } from 'vitest';
import pino from 'pino';

import litellmModule from '../index.js';
import { ToolRegistrar } from '../../../src/tool-registry.js';
import { RateLimiter } from '../../../src/utils/rate-limiter.js';
import { EventBus } from '../../../src/utils/event-bus.js';
import { HttpClient } from '../../../src/utils/http-client.js';
import type { SharedServices } from '../../../src/types.js';

const silent = pino({ level: 'silent' });
const ctx = { client: { id: 'c', role: 'admin' }, toolName: '', module: 'litellm', startedAt: 0 };

interface Resp { ok?: boolean; status?: number; data?: unknown }

function makeServices(responses: Resp[]) {
  const http = new HttpClient(silent);
  const calls: Array<{ url: string; method?: string; headers?: Record<string, string>; body?: unknown }> = [];
  vi.spyOn(http, 'request').mockImplementation(async (url, opts) => {
    calls.push({ url, method: opts?.method, headers: opts?.headers, body: opts?.body });
    const next = responses.shift() ?? { ok: true, status: 200, data: {} };
    return {
      status: next.status ?? 200,
      ok: next.ok ?? true,
      headers: {},
      data: next.data as never,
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

async function setup(
  responses: Resp[],
  overrides: Partial<Parameters<typeof litellmModule.register>[1]> = {},
) {
  const { services, calls } = makeServices(responses);
  const registrar = new ToolRegistrar({
    module: 'litellm',
    logger: silent,
    rateLimiter: services.rateLimiter,
  });
  await litellmModule.register(
    registrar,
    {
      enabled: true,
      baseUrl: 'http://litellm.test:4000',
      apiKey: 'sk-test',
      defaultModel: 'gpt-4o-mini',
      timeoutMs: 5000,
      ...overrides,
    },
    services,
  );
  return { tools: registrar.tools, services, calls };
}

describe('litellm module', () => {
  it('list_models hits /v1/models with bearer auth', async () => {
    const { tools, calls } = await setup([{ ok: true, data: { data: [{ id: 'gpt-4o' }] } }]);
    const tool = tools.find((t) => t.name === 'litellm.list_models')!;
    const result = await tool.handler({}, ctx);
    expect(result.success).toBe(true);
    expect(calls[0]?.url).toBe('http://litellm.test:4000/v1/models');
    expect(calls[0]?.headers?.Authorization).toBe('Bearer sk-test');
  });

  it('chat_completion uses defaultModel when none provided', async () => {
    const { tools, calls } = await setup([{ ok: true, data: { id: 'cmpl-1' } }]);
    const tool = tools.find((t) => t.name === 'litellm.chat_completion')!;
    const result = await tool.handler(
      { messages: [{ role: 'user', content: 'hi' }] },
      ctx,
    );
    expect(result.success).toBe(true);
    expect((calls[0]?.body as { model: string }).model).toBe('gpt-4o-mini');
  });

  it('chat_completion rejects streaming', async () => {
    const { tools } = await setup([]);
    const tool = tools.find((t) => t.name === 'litellm.chat_completion')!;
    const result = await tool.handler(
      { messages: [{ role: 'user', content: 'hi' }], stream: true },
      ctx,
    );
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('BAD_INPUT');
  });

  it('chat_completion fails when no model and no default', async () => {
    const { tools } = await setup([], { defaultModel: undefined });
    const tool = tools.find((t) => t.name === 'litellm.chat_completion')!;
    const result = await tool.handler({ messages: [{ role: 'user', content: 'hi' }] }, ctx);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('MODEL_REQUIRED');
  });

  it('health_check returns reachable on first 2xx', async () => {
    const { tools } = await setup([{ ok: true, status: 200, data: { ok: true } }]);
    const tool = tools.find((t) => t.name === 'litellm.health_check')!;
    const result = await tool.handler({}, ctx);
    expect(result.success).toBe(true);
    if (result.success) expect((result.data as { reachable: boolean }).reachable).toBe(true);
  });

  it('chat_completion surfaces non-2xx as error', async () => {
    const { tools } = await setup([{ ok: false, status: 500, data: {} }]);
    const tool = tools.find((t) => t.name === 'litellm.chat_completion')!;
    const result = await tool.handler({ messages: [{ role: 'user', content: 'hi' }] }, ctx);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toMatch(/HTTP 500/);
  });
});
