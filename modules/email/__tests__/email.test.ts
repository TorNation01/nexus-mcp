import { describe, it, expect } from 'vitest';
import pino from 'pino';

import emailModule from '../index.js';
import { ToolRegistrar } from '../../../src/tool-registry.js';
import { RateLimiter } from '../../../src/utils/rate-limiter.js';
import { EventBus } from '../../../src/utils/event-bus.js';
import type { SharedServices } from '../../../src/types.js';

const silent = pino({ level: 'silent' });
const ctx = { client: { id: 'c', role: 'admin' }, toolName: '', module: 'email', startedAt: 0 };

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

async function setup(config: Parameters<typeof emailModule.register>[1]) {
  const services = makeServices();
  const registrar = new ToolRegistrar({
    module: 'email',
    logger: silent,
    rateLimiter: services.rateLimiter,
  });
  await emailModule.register(registrar, config, services);
  return { tools: registrar.tools, services };
}

describe('email module', () => {
  it('email.send fails fast when SMTP is not configured', async () => {
    const { tools } = await setup({ enabled: true, maxFetch: 25 });
    const tool = tools.find((t) => t.name === 'email.send')!;
    const result = await tool.handler(
      { to: 'x@example.com', subject: 's', text: 'hi' },
      ctx,
    );
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('SMTP_NOT_CONFIGURED');
  });

  it('email.send rejects messages with no body', async () => {
    const { tools } = await setup({
      enabled: true,
      maxFetch: 25,
      smtp: {
        host: '127.0.0.1',
        port: 1,
        secure: false,
        from: 'sender@example.com',
      },
    });
    const tool = tools.find((t) => t.name === 'email.send')!;
    const result = await tool.handler({ to: 'x@example.com', subject: 's' }, ctx);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('BAD_INPUT');
  });

  it('email.list_inbox fails fast when IMAP is not configured', async () => {
    const { tools } = await setup({ enabled: true, maxFetch: 25 });
    const tool = tools.find((t) => t.name === 'email.list_inbox')!;
    const result = await tool.handler({}, ctx);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('IMAP_NOT_CONFIGURED');
  });

  it('email.health succeeds with neither transport configured (returns empty object)', async () => {
    const { tools } = await setup({ enabled: true, maxFetch: 25 });
    const tool = tools.find((t) => t.name === 'email.health')!;
    const result = await tool.handler({}, ctx);
    expect(result.success).toBe(true);
    if (result.success) expect(result.data).toEqual({});
  });
});
