import { readFileSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';

import { parse as parseYaml } from 'yaml';
import { z } from 'zod';

import type { NexusConfig } from '../types.js';
import { SecretsManager } from './secrets.js';

const numericString = z.union([z.string(), z.number()]).transform((v) => {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) throw new Error(`Expected numeric value, got "${String(v)}"`);
  return n;
});

const ServerSchema = z.object({
  host: z.string().default('0.0.0.0'),
  port: numericString.default(3100),
  transport: z.enum(['http', 'stdio']).default('http'),
  logLevel: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
});

const ClientSchema = z.object({
  id: z.string().min(1),
  token: z.string().min(1),
  role: z.string().min(1),
});

const RoleSchema = z.object({
  modules: z.union([z.literal('*'), z.array(z.string())]),
});

const RateLimitRuleSchema = z.object({
  requestsPerMinute: numericString,
  burst: numericString,
});

const RateLimitsSchema = z.object({
  default: RateLimitRuleSchema,
  modules: z.record(z.string(), RateLimitRuleSchema).default({}),
});

const ModulesConfigSchema = z.object({
  enabled: z.array(z.string()).default([]),
  disabled: z.array(z.string()).default([]),
});

const NexusConfigSchema = z.object({
  server: ServerSchema,
  clients: z.array(ClientSchema).default([]),
  roles: z.record(z.string(), RoleSchema).default({}),
  rateLimits: RateLimitsSchema.default({
    default: { requestsPerMinute: 120, burst: 20 },
    modules: {},
  }),
  modules: ModulesConfigSchema.default({ enabled: [], disabled: [] }),
});

export class ConfigManager {
  private rootDir: string;
  private secrets: SecretsManager;
  private config: NexusConfig;

  constructor(rootDir: string, secrets: SecretsManager) {
    this.rootDir = rootDir;
    this.secrets = secrets;
    this.config = this.loadServerConfig();
  }

  private loadServerConfig(): NexusConfig {
    const path = join(this.rootDir, 'nexus.config.yaml');
    if (!existsSync(path)) {
      throw new Error(`nexus.config.yaml not found at ${path}`);
    }

    const raw = readFileSync(path, 'utf8');
    const resolved = this.secrets.resolveString(raw);
    const parsed = parseYaml(resolved) as unknown;
    return NexusConfigSchema.parse(parsed) as NexusConfig;
  }

  reload(): void {
    this.secrets.load();
    this.config = this.loadServerConfig();
  }

  get(): NexusConfig {
    return this.config;
  }

  rootPath(): string {
    return this.rootDir;
  }

  loadModuleConfig<T>(moduleName: string, schema: z.ZodType<T>): T | null {
    const yamlPath = resolve(this.rootDir, 'modules', moduleName, 'config.yaml');
    if (!existsSync(yamlPath)) {
      const empty = schema.safeParse({});
      if (empty.success) return empty.data;
      return null;
    }

    const raw = readFileSync(yamlPath, 'utf8');
    const resolved = this.secrets.resolveString(raw);
    const parsed = parseYaml(resolved) ?? {};
    return schema.parse(parsed);
  }
}
