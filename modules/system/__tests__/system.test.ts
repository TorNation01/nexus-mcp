import { describe, it, expect } from 'vitest';
import pino from 'pino';

import systemModule from '../index.js';
import { ToolRegistrar } from '../../../src/tool-registry.js';
import { RateLimiter } from '../../../src/utils/rate-limiter.js';
import type { ModuleRegistryEntry, SharedServices } from '../../../src/types.js';

const silent = pino({ level: 'silent' });

function makeServices(): { services: SharedServices; registry: ModuleRegistryEntry[] } {
  const registry: ModuleRegistryEntry[] = [
    {
      name: 'system',
      version: '1.0.0',
      description: '',
      status: 'active',
      tools: ['system.ping', 'system.health'],
      loadedAt: new Date(),
    },
    {
      name: 'fake',
      version: '0.1.0',
      description: '',
      status: 'error',
      tools: [],
      loadedAt: new Date(),
      error: 'fake error',
    },
  ];

  const services: SharedServices = {
    logger: silent,
    config: {} as never,
    secrets: {} as never,
    rateLimiter: new RateLimiter({ default: { requestsPerMinute: 120, burst: 20 }, modules: {} }),
    eventBus: {} as never,
    httpClient: {} as never,
    registry: () => registry,
  };
  return { services, registry };
}

describe('system module', () => {
  it('registers all expected tools', async () => {
    const { services } = makeServices();
    const registrar = new ToolRegistrar({
      module: 'system',
      logger: silent,
      rateLimiter: services.rateLimiter,
    });
    await systemModule.register(registrar, { enabled: true }, services);
    const names = registrar.tools.map((t) => t.name).sort();
    expect(names).toEqual(
      ['system.health', 'system.list_modules', 'system.list_tools', 'system.ping', 'system.version'].sort(),
    );
  });

  it('ping returns pong + timestamp', async () => {
    const { services } = makeServices();
    const registrar = new ToolRegistrar({
      module: 'system',
      logger: silent,
      rateLimiter: services.rateLimiter,
    });
    await systemModule.register(registrar, { enabled: true }, services);
    const ping = registrar.tools.find((t) => t.name === 'system.ping')!;
    const result = await ping.handler({}, {
      client: { id: 'c', role: 'admin' },
      toolName: 'system.ping',
      module: 'system',
      startedAt: 0,
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect((result.data as { pong: boolean }).pong).toBe(true);
      expect(typeof (result.data as { timestamp: string }).timestamp).toBe('string');
    }
  });

  it('health reports per-module status and ok=false when any module is in error', async () => {
    const { services } = makeServices();
    const registrar = new ToolRegistrar({
      module: 'system',
      logger: silent,
      rateLimiter: services.rateLimiter,
    });
    await systemModule.register(registrar, { enabled: true }, services);
    const health = registrar.tools.find((t) => t.name === 'system.health')!;
    const result = await health.handler({}, {
      client: { id: 'c', role: 'admin' },
      toolName: 'system.health',
      module: 'system',
      startedAt: 0,
    });
    expect(result.success).toBe(true);
    if (result.success) {
      const data = result.data as { ok: boolean; modules: Array<{ name: string; status: string }> };
      expect(data.ok).toBe(false);
      const fake = data.modules.find((m) => m.name === 'fake');
      expect(fake?.status).toBe('error');
    }
  });

  it('list_modules excludes disabled by default', async () => {
    const { services, registry } = makeServices();
    registry.push({
      name: 'sleeper',
      version: '0',
      description: '',
      status: 'disabled',
      tools: [],
      loadedAt: new Date(),
    });
    const registrar = new ToolRegistrar({
      module: 'system',
      logger: silent,
      rateLimiter: services.rateLimiter,
    });
    await systemModule.register(registrar, { enabled: true }, services);
    const tool = registrar.tools.find((t) => t.name === 'system.list_modules')!;
    const r1 = await tool.handler({}, {
      client: { id: 'c', role: 'admin' },
      toolName: 'system.list_modules',
      module: 'system',
      startedAt: 0,
    });
    if (r1.success) {
      const names = (r1.data as { modules: Array<{ name: string }> }).modules.map((m) => m.name);
      expect(names).not.toContain('sleeper');
    }

    const r2 = await tool.handler({ includeDisabled: true }, {
      client: { id: 'c', role: 'admin' },
      toolName: 'system.list_modules',
      module: 'system',
      startedAt: 0,
    });
    if (r2.success) {
      const names = (r2.data as { modules: Array<{ name: string }> }).modules.map((m) => m.name);
      expect(names).toContain('sleeper');
    }
  });

  it('list_tools filters by module name', async () => {
    const { services } = makeServices();
    const registrar = new ToolRegistrar({
      module: 'system',
      logger: silent,
      rateLimiter: services.rateLimiter,
    });
    await systemModule.register(registrar, { enabled: true }, services);
    const tool = registrar.tools.find((t) => t.name === 'system.list_tools')!;
    const result = await tool.handler({ moduleFilter: 'system' }, {
      client: { id: 'c', role: 'admin' },
      toolName: 'system.list_tools',
      module: 'system',
      startedAt: 0,
    });
    expect(result.success).toBe(true);
    if (result.success) {
      const data = result.data as { tools: Array<{ module: string }> };
      expect(data.tools.every((t) => t.module === 'system')).toBe(true);
    }
  });
});
