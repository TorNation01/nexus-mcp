import type { Logger } from 'pino';
import type { z } from 'zod';

import type { ToolRegistrar } from './tool-registry.js';
import type { ConfigManager } from './utils/config.js';
import type { EventBus } from './utils/event-bus.js';
import type { HttpClient } from './utils/http-client.js';
import type { RateLimiter } from './utils/rate-limiter.js';
import type { SecretsManager } from './utils/secrets.js';

export type LogLevel = 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace';

export type TransportKind = 'http' | 'stdio';

export interface ServerConfig {
  host: string;
  port: number;
  transport: TransportKind;
  logLevel: LogLevel;
}

export interface ClientConfig {
  id: string;
  token: string;
  role: string;
}

export interface RoleConfig {
  modules: string[] | '*';
}

export interface RateLimitRule {
  requestsPerMinute: number;
  burst: number;
}

export interface RateLimitsConfig {
  default: RateLimitRule;
  modules: Record<string, RateLimitRule>;
}

export interface ModulesConfig {
  enabled: string[];
  disabled: string[];
}

export interface NexusConfig {
  server: ServerConfig;
  clients: ClientConfig[];
  roles: Record<string, RoleConfig>;
  rateLimits: RateLimitsConfig;
  modules: ModulesConfig;
}

export interface ClientIdentity {
  id: string;
  role: string;
}

export type ModuleStatus = 'active' | 'disabled' | 'error';

export interface ModuleRegistryEntry {
  name: string;
  version: string;
  description: string;
  status: ModuleStatus;
  tools: string[];
  loadedAt: Date;
  error?: string;
}

export interface ToolSuccess<T> {
  success: true;
  data: T;
}

export interface ToolFailure {
  success: false;
  error: string;
  code?: string;
  retryAfter?: number;
}

export type ToolResult<T = unknown> = ToolSuccess<T> | ToolFailure;

export interface ModuleConfigBase {
  enabled?: boolean;
  [key: string]: unknown;
}

export interface SharedServices {
  logger: Logger;
  config: ConfigManager;
  secrets: SecretsManager;
  rateLimiter: RateLimiter;
  eventBus: EventBus;
  httpClient: HttpClient;
  registry: () => ModuleRegistryEntry[];
}

export interface NexusModule<TConfig extends ModuleConfigBase = ModuleConfigBase> {
  name: string;
  version: string;
  description: string;
  configSchema?: z.ZodType<TConfig, z.ZodTypeDef, unknown>;
  register(
    server: ToolRegistrar,
    config: TConfig,
    services: SharedServices,
  ): Promise<void> | void;
  healthCheck?(): Promise<{ healthy: boolean; details?: string }>;
  shutdown?(): Promise<void>;
}

export function ok<T>(data: T): ToolSuccess<T> {
  return { success: true, data };
}

export function fail(error: string, code?: string, retryAfter?: number): ToolFailure {
  return { success: false, error, code, retryAfter };
}
