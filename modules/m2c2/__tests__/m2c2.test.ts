import { describe, it, expect, vi } from 'vitest';
import pino from 'pino';

import m2c2Module from '../index.js';
import { ToolRegistrar } from '../../../src/tool-registry.js';
import { RateLimiter } from '../../../src/utils/rate-limiter.js';
import { EventBus } from '../../../src/utils/event-bus.js';
import { HttpClient } from '../../../src/utils/http-client.js';
import type { SharedServices } from '../../../src/types.js';

const silent = pino({ level: 'silent' });
const ctx = { client: { id: 'c', role: 'admin' }, toolName: '', module: 'm2c2', startedAt: 0 };

interface Resp { ok?: boolean; status?: number; data?: unknown }

function makeServices(responses: Resp[]) {
  const http = new HttpClient(silent);
  const calls: Array<{ url: string; method?: string; headers?: Record<string, string> }> = [];
  vi.spyOn(http, 'request').mockImplementation(async (url, opts) => {
    calls.push({ url, method: opts?.method, headers: opts?.headers });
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

async function setup(responses: Resp[]) {
  const { services, calls } = makeServices(responses);
  const registrar = new ToolRegistrar({
    module: 'm2c2',
    logger: silent,
    rateLimiter: services.rateLimiter,
  });
  await m2c2Module.register(
    registrar,
    {
      enabled: true,
      baseUrl: 'https://m2c2.test',
      apiToken: 't',
      timeoutMs: 5000,
    },
    services,
  );
  return { tools: registrar.tools, calls };
}

describe('m2c2 module', () => {
  it('device_list sends bearer token', async () => {
    const { tools, calls } = await setup([{ ok: true, data: [{ id: 'a' }] }]);
    const tool = tools.find((t) => t.name === 'm2c2.device_list')!;
    const result = await tool.handler({}, ctx);
    expect(result.success).toBe(true);
    expect(calls[0]?.headers?.Authorization).toBe('Bearer t');
  });

  it('device_control without confirm rejected', async () => {
    const { tools } = await setup([]);
    const tool = tools.find((t) => t.name === 'm2c2.device_control')!;
    const result = await tool.handler({ deviceId: 'a', command: 'on', confirm: false }, ctx);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('CONFIRM_REQUIRED');
  });

  it('device_control with confirm posts to control endpoint', async () => {
    const { tools, calls } = await setup([{ ok: true, data: { ok: true } }]);
    const tool = tools.find((t) => t.name === 'm2c2.device_control')!;
    const result = await tool.handler(
      { deviceId: 'lamp-1', command: 'on', confirm: true },
      ctx,
    );
    expect(result.success).toBe(true);
    expect(calls[0]?.url).toContain('/api/devices/lamp-1/command');
    expect(calls[0]?.method).toBe('POST');
  });

  it('sensor_data without deviceId hits /api/sensors', async () => {
    const { tools, calls } = await setup([{ ok: true, data: {} }]);
    const tool = tools.find((t) => t.name === 'm2c2.sensor_data')!;
    const result = await tool.handler({}, ctx);
    expect(result.success).toBe(true);
    expect(calls[0]?.url).toBe('https://m2c2.test/api/sensors');
  });

  it('non-2xx surfaces as failure', async () => {
    const { tools } = await setup([{ ok: false, status: 503 }]);
    const tool = tools.find((t) => t.name === 'm2c2.device_status')!;
    const result = await tool.handler({ deviceId: 'a' }, ctx);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toMatch(/HTTP 503/);
  });
});
