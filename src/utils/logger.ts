import pino, { type Logger, type LoggerOptions } from 'pino';

import type { LogLevel } from '../types.js';

let rootLogger: Logger | null = null;

export interface LoggerInit {
  level: LogLevel;
  pretty?: boolean;
}

export function initLogger(init: LoggerInit): Logger {
  const options: LoggerOptions = {
    level: init.level,
    base: { service: 'nexus-mcp' },
    timestamp: pino.stdTimeFunctions.isoTime,
  };

  rootLogger = init.pretty
    ? pino(
        options,
        pino.transport({
          target: 'pino-pretty',
          options: { colorize: true, translateTime: 'SYS:standard' },
        }),
      )
    : pino(options);

  return rootLogger;
}

export function getRootLogger(): Logger {
  if (!rootLogger) {
    rootLogger = pino({ level: 'info', base: { service: 'nexus-mcp' } });
  }
  return rootLogger;
}

export function createLogger(name: string): Logger {
  return getRootLogger().child({ name });
}

const SENSITIVE_KEYS = new Set([
  'password',
  'token',
  'apikey',
  'api_key',
  'secret',
  'authorization',
  'cookie',
  'private_key',
  'privatekey',
]);

export function redact(obj: unknown): unknown {
  if (obj == null) return obj;
  if (Array.isArray(obj)) return obj.map(redact);
  if (typeof obj !== 'object') return obj;

  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
    if (SENSITIVE_KEYS.has(key.toLowerCase())) {
      result[key] = '[REDACTED]';
    } else {
      result[key] = redact(value);
    }
  }
  return result;
}
