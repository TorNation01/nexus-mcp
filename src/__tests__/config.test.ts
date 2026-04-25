import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { z } from 'zod';

import { ConfigManager } from '../utils/config.js';
import { SecretsManager } from '../utils/secrets.js';

describe('ConfigManager', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'nexus-config-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function writeServerConfig(yaml: string): void {
    writeFileSync(join(dir, 'nexus.config.yaml'), yaml);
  }

  it('loads, resolves secrets, and validates server config', () => {
    writeFileSync(join(dir, '.env'), 'NEXUS_TOKEN_X=topsecret\n');
    writeServerConfig(`
server:
  host: 127.0.0.1
  port: 3100
  transport: http
  logLevel: info
clients:
  - id: alpha
    token: \${NEXUS_TOKEN_X}
    role: admin
roles:
  admin:
    modules: "*"
rateLimits:
  default:
    requestsPerMinute: 120
    burst: 20
  modules: {}
modules:
  enabled: []
  disabled: []
`);
    const secrets = new SecretsManager(join(dir, '.env'));
    const cfg = new ConfigManager(dir, secrets).get();
    expect(cfg.server.host).toBe('127.0.0.1');
    expect(cfg.server.port).toBe(3100);
    expect(cfg.clients[0]?.token).toBe('topsecret');
    expect(cfg.roles.admin?.modules).toBe('*');
  });

  it('throws when nexus.config.yaml is missing', () => {
    const secrets = new SecretsManager(join(dir, '.env-missing'));
    expect(() => new ConfigManager(dir, secrets)).toThrow(/nexus.config.yaml/);
  });

  it('coerces numeric strings from secret substitution', () => {
    writeFileSync(join(dir, '.env'), 'NEXUS_PORT=4040\n');
    writeServerConfig(`
server:
  host: 0.0.0.0
  port: \${NEXUS_PORT}
  transport: http
  logLevel: info
clients: []
roles: {}
rateLimits:
  default:
    requestsPerMinute: 60
    burst: 10
  modules: {}
modules:
  enabled: []
  disabled: []
`);
    const secrets = new SecretsManager(join(dir, '.env'));
    const cfg = new ConfigManager(dir, secrets).get();
    expect(cfg.server.port).toBe(4040);
  });

  it('loads module config with schema validation', () => {
    writeFileSync(join(dir, '.env'), '');
    writeServerConfig(`
server:
  host: 0.0.0.0
  port: 3100
  transport: http
  logLevel: info
clients: []
roles: {}
rateLimits:
  default: { requestsPerMinute: 60, burst: 10 }
  modules: {}
modules:
  enabled: []
  disabled: []
`);

    mkdirSync(join(dir, 'modules', 'foo'), { recursive: true });
    writeFileSync(join(dir, 'modules', 'foo', 'config.yaml'), 'enabled: true\nname: bar\n');

    const schema = z.object({
      enabled: z.boolean(),
      name: z.string(),
    });

    const secrets = new SecretsManager(join(dir, '.env'));
    const mgr = new ConfigManager(dir, secrets);
    expect(mgr.loadModuleConfig('foo', schema)).toEqual({ enabled: true, name: 'bar' });
  });
});
