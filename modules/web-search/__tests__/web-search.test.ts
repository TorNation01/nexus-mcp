import { describe, it, expect, vi } from 'vitest';
import pino from 'pino';

import webSearchModule from '../index.js';
import { ToolRegistrar } from '../../../src/tool-registry.js';
import { RateLimiter } from '../../../src/utils/rate-limiter.js';
import { EventBus } from '../../../src/utils/event-bus.js';
import { HttpClient } from '../../../src/utils/http-client.js';
import type { SharedServices } from '../../../src/types.js';

const silent = pino({ level: 'silent' });
const ctx = { client: { id: 'c', role: 'admin' }, toolName: '', module: 'web-search', startedAt: 0 };

interface Resp { ok?: boolean; status?: number; data?: unknown; raw?: string; headers?: Record<string, string> }

function makeServices(responses: Resp[]) {
  const http = new HttpClient(silent);
  const calls: Array<{ url: string; headers?: Record<string, string> }> = [];
  vi.spyOn(http, 'request').mockImplementation(async (url, opts) => {
    calls.push({ url, headers: opts?.headers });
    const next = responses.shift() ?? { ok: true, status: 200 };
    return {
      status: next.status ?? 200,
      ok: next.ok ?? true,
      headers: next.headers ?? {},
      data: (next.data ?? {}) as never,
      raw: next.raw ?? '',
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
  provider: 'brave' | 'serpapi' = 'brave',
) {
  const { services, calls } = makeServices(responses);
  const registrar = new ToolRegistrar({
    module: 'web-search',
    logger: silent,
    rateLimiter: services.rateLimiter,
  });
  await webSearchModule.register(
    registrar,
    {
      enabled: true,
      provider,
      apiKey: 'k',
      defaultCount: 3,
      fetchTimeoutMs: 5000,
      maxFetchBytes: 1024,
    },
    services,
  );
  return { tools: registrar.tools, calls };
}

describe('web-search module (brave)', () => {
  it('search hits brave api with subscription header', async () => {
    const { tools, calls } = await setup([
      {
        ok: true,
        data: {
          web: { results: [{ title: 'hi', url: 'https://x', description: 'd' }] },
        },
      },
    ]);
    const tool = tools.find((t) => t.name === 'web-search.search')!;
    const result = await tool.handler({ query: 'foo' }, ctx);
    expect(result.success).toBe(true);
    expect(calls[0]?.url).toContain('api.search.brave.com');
    expect(calls[0]?.headers?.['X-Subscription-Token']).toBe('k');
    if (result.success) {
      expect((result.data as { count: number }).count).toBe(1);
    }
  });

  it('search reports failure on non-2xx', async () => {
    const { tools } = await setup([{ ok: false, status: 429 }]);
    const tool = tools.find((t) => t.name === 'web-search.search')!;
    const result = await tool.handler({ query: 'foo' }, ctx);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toMatch(/Brave search HTTP 429/);
  });

  it('fetch_page returns body and respects truncation', async () => {
    const long = 'x'.repeat(2048);
    const { tools } = await setup([
      { ok: true, status: 200, headers: { 'content-type': 'text/html' }, raw: long },
    ]);
    const tool = tools.find((t) => t.name === 'web-search.fetch_page')!;
    const result = await tool.handler({ url: 'https://example.com' }, ctx);
    expect(result.success).toBe(true);
    if (result.success) {
      const data = result.data as { truncated: boolean; body: string };
      expect(data.truncated).toBe(true);
      expect(data.body.length).toBe(1024);
    }
  });
});

describe('web-search module (serpapi)', () => {
  it('search hits serpapi.com', async () => {
    const { tools, calls } = await setup(
      [
        {
          ok: true,
          data: { organic_results: [{ title: 't', link: 'https://x', snippet: 's' }] },
        },
      ],
      'serpapi',
    );
    const tool = tools.find((t) => t.name === 'web-search.search')!;
    const result = await tool.handler({ query: 'foo' }, ctx);
    expect(result.success).toBe(true);
    expect(calls[0]?.url).toContain('serpapi.com/search.json');
  });
});
