import { describe, it, expect } from 'vitest';
import pino from 'pino';

import dockerModule from '../index.js';
import { ToolRegistrar } from '../../../src/tool-registry.js';
import { RateLimiter } from '../../../src/utils/rate-limiter.js';
import { EventBus } from '../../../src/utils/event-bus.js';
import type { SharedServices } from '../../../src/types.js';

const silent = pino({ level: 'silent' });
const ctx = { client: { id: 'c', role: 'admin' }, toolName: '', module: 'docker', startedAt: 0 };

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

async function setup() {
  const services = makeServices();
  const registrar = new ToolRegistrar({
    module: 'docker',
    logger: silent,
    rateLimiter: services.rateLimiter,
  });
  await dockerModule.register(
    registrar,
    {
      enabled: true,
      socketPath: process.platform === 'win32' ? '//./pipe/does-not-exist' : '/tmp/does-not-exist.sock',
      defaultLogsTail: 50,
      maxLogsBytes: 10_000,
    },
    services,
  );
  return registrar.tools;
}

describe('docker module', () => {
  it('registers expected tools', async () => {
    const tools = await setup();
    const names = tools.map((t) => t.name).sort();
    expect(names).toContain('docker.ping');
    expect(names).toContain('docker.list_containers');
    expect(names).toContain('docker.list_images');
    expect(names).toContain('docker.container_logs');
    expect(names).toContain('docker.container_stats');
    expect(names).toContain('docker.start_container');
    expect(names).toContain('docker.stop_container');
    expect(names).toContain('docker.restart_container');
  });

  it('start_container without confirm fails fast (no socket call)', async () => {
    const tools = await setup();
    const tool = tools.find((t) => t.name === 'docker.start_container')!;
    const result = await tool.handler({ id: 'whatever', confirm: false }, ctx);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('CONFIRM_REQUIRED');
  });

  it('stop_container without confirm fails fast', async () => {
    const tools = await setup();
    const tool = tools.find((t) => t.name === 'docker.stop_container')!;
    const result = await tool.handler({ id: 'whatever', confirm: false }, ctx);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('CONFIRM_REQUIRED');
  });

  it('ping with no docker daemon returns failure (does not throw)', async () => {
    const tools = await setup();
    const tool = tools.find((t) => t.name === 'docker.ping')!;
    const result = await tool.handler({}, ctx);
    expect(result.success).toBe(false);
  });
});
