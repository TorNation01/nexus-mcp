import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import pino from 'pino';

import { ModuleLoader } from '../module-loader.js';
import { RateLimiter } from '../utils/rate-limiter.js';
import { EventBus } from '../utils/event-bus.js';
import { HttpClient } from '../utils/http-client.js';
import { SecretsManager } from '../utils/secrets.js';
import type { NexusConfig, SharedServices } from '../types.js';

const silent = pino({ level: 'silent' });

const baseConfig: NexusConfig = {
  server: { host: '0.0.0.0', port: 3100, transport: 'http', logLevel: 'info' },
  clients: [],
  roles: {},
  rateLimits: { default: { requestsPerMinute: 60, burst: 10 }, modules: {} },
  modules: { enabled: [], disabled: [] },
};

describe('ModuleLoader', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'nexus-loader-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function makeServices(): SharedServices {
    const secrets = new SecretsManager(join(dir, '.env'));
    const config = {
      get: () => baseConfig,
      reload: () => undefined,
      rootPath: () => dir,
      loadModuleConfig: <T>(_n: string, _s: { parse: (v: unknown) => T }): T => ({} as T),
    } as unknown as SharedServices['config'];

    return {
      logger: silent,
      config,
      secrets,
      rateLimiter: new RateLimiter(baseConfig.rateLimits),
      eventBus: new EventBus(silent),
      httpClient: new HttpClient(silent),
      registry: () => [],
    };
  }

  function modulesDir(): string {
    return join(dir, 'modules');
  }

  function writeModule(name: string, body: string): void {
    const modDir = join(modulesDir(), name);
    mkdirSync(modDir, { recursive: true });
    writeFileSync(join(modDir, 'index.js'), body);
  }

  it('loads a valid module and records its tools', async () => {
    writeModule(
      'mod-a',
      `
export default {
  name: 'mod-a',
  version: '0.1.0',
  description: 'test',
  register(server) {
    server.tool('mod-a.hi', 'say hi', {}, async () => ({ success: true, data: 'hi' }));
  },
};
`,
    );
    const loader = new ModuleLoader(modulesDir(), silent);
    const result = await loader.load(makeServices(), baseConfig);
    expect(result.registry).toHaveLength(1);
    expect(result.registry[0]?.status).toBe('active');
    expect(result.registry[0]?.tools).toEqual(['mod-a.hi']);
    expect(result.tools).toHaveLength(1);
  });

  it('does not crash when one module is broken', async () => {
    writeModule(
      'good',
      `
export default {
  name: 'good',
  version: '0.1.0',
  description: '',
  register(server) {
    server.tool('good.t', 'desc', {}, async () => ({ success: true, data: 1 }));
  },
};
`,
    );
    writeModule('bad', `throw new Error('intentional load failure');`);

    const loader = new ModuleLoader(modulesDir(), silent);
    const result = await loader.load(makeServices(), baseConfig);

    expect(result.registry).toHaveLength(2);
    const good = result.registry.find((r) => r.name === 'good');
    const bad = result.registry.find((r) => r.name === 'bad');
    expect(good?.status).toBe('active');
    expect(bad?.status).toBe('error');
    expect(bad?.error).toMatch(/intentional/);
  });

  it('skips modules listed in modules.disabled', async () => {
    writeModule(
      'sleeper',
      `
export default {
  name: 'sleeper',
  version: '0.1.0',
  description: '',
  register(server) {
    server.tool('sleeper.t', '', {}, async () => ({ success: true, data: 0 }));
  },
};
`,
    );
    const cfg: NexusConfig = {
      ...baseConfig,
      modules: { enabled: [], disabled: ['sleeper'] },
    };
    const loader = new ModuleLoader(modulesDir(), silent);
    const result = await loader.load(makeServices(), cfg);
    expect(result.registry[0]?.status).toBe('disabled');
    expect(result.tools).toHaveLength(0);
  });

  it('honors enabled allow-list when non-empty', async () => {
    writeModule(
      'a',
      `export default { name: 'a', version: '0', description: '', register(s) { s.tool('a.x', '', {}, async () => ({ success: true, data: 0 })); } };`,
    );
    writeModule(
      'b',
      `export default { name: 'b', version: '0', description: '', register(s) { s.tool('b.x', '', {}, async () => ({ success: true, data: 0 })); } };`,
    );
    const cfg: NexusConfig = { ...baseConfig, modules: { enabled: ['a'], disabled: [] } };
    const loader = new ModuleLoader(modulesDir(), silent);
    const result = await loader.load(makeServices(), cfg);
    const a = result.registry.find((r) => r.name === 'a');
    const b = result.registry.find((r) => r.name === 'b');
    expect(a?.status).toBe('active');
    expect(b?.status).toBe('disabled');
  });

  it('reports error when module exports nothing valid', async () => {
    writeModule('bogus', `export const random = { not: 'a module' };`);
    const loader = new ModuleLoader(modulesDir(), silent);
    const result = await loader.load(makeServices(), baseConfig);
    expect(result.registry[0]?.status).toBe('error');
  });
});

