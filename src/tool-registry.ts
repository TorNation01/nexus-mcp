import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Logger } from 'pino';
import type { ZodRawShape, ZodTypeAny } from 'zod';

import type { ClientIdentity, ToolResult } from './types.js';
import type { RateLimiter } from './utils/rate-limiter.js';
import { redact } from './utils/logger.js';

export interface ToolCallContext {
  client: ClientIdentity;
  toolName: string;
  module: string;
  startedAt: number;
}

export type ToolHandler<TInput = Record<string, unknown>, TResult = unknown> = (
  input: TInput,
  context: ToolCallContext,
) => Promise<ToolResult<TResult>> | ToolResult<TResult>;

export interface RegisteredTool {
  module: string;
  name: string;
  description: string;
  schema: ZodRawShape;
  handler: ToolHandler;
}

export interface RegistrarOptions {
  module: string;
  logger: Logger;
  rateLimiter: RateLimiter;
}

export class ToolRegistrar {
  readonly tools: RegisteredTool[] = [];
  private moduleName: string;
  private logger: Logger;

  constructor(opts: RegistrarOptions) {
    this.moduleName = opts.module;
    this.logger = opts.logger;
  }

  tool<S extends ZodRawShape>(
    name: string,
    description: string,
    schema: S,
    handler: ToolHandler,
    meta?: { module?: string },
  ): void {
    if (this.tools.some((t) => t.name === name)) {
      throw new Error(`Duplicate tool registration: ${name}`);
    }
    const moduleName = meta?.module ?? this.moduleName;
    this.tools.push({
      module: moduleName,
      name,
      description,
      schema: schema as unknown as ZodRawShape,
      handler,
    });
    this.logger.debug({ tool: name, module: moduleName }, 'tool registered');
  }
}

export interface BindOptions {
  client: ClientIdentity;
  rateLimiter: RateLimiter;
  logger: Logger;
  permittedModules: (moduleName: string) => boolean;
}

export function bindToolsToServer(
  server: McpServer,
  tools: RegisteredTool[],
  opts: BindOptions,
): string[] {
  const bound: string[] = [];
  for (const tool of tools) {
    if (!opts.permittedModules(tool.module)) continue;
    const handler = tool.handler;
    const moduleName = tool.module;

    server.tool(
      tool.name,
      tool.description,
      tool.schema,
      async (input: Record<string, unknown>) => {
        const startedAt = Date.now();
        const decision = opts.rateLimiter.check(moduleName, opts.client.id);
        const log = opts.logger.child({
          tool: tool.name,
          module: moduleName,
          client: opts.client.id,
        });

        if (!decision.allowed) {
          log.warn({ retryAfter: decision.retryAfter }, 'rate limited');
          return toMcpResult({
            success: false,
            error: `Rate limit exceeded. Retry after ${decision.retryAfter ?? 1}s.`,
            code: 'RATE_LIMITED',
            retryAfter: decision.retryAfter,
          });
        }

        try {
          const result = await handler(input, {
            client: opts.client,
            toolName: tool.name,
            module: moduleName,
            startedAt,
          });
          const latency = Date.now() - startedAt;
          log.info(
            { latency, success: result.success, params: redact(input) },
            'tool call completed',
          );
          return toMcpResult(result);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          log.error({ error: message, params: redact(input) }, 'tool handler threw');
          return toMcpResult({ success: false, error: message, code: 'HANDLER_ERROR' });
        }
      },
    );
    bound.push(tool.name);
  }
  return bound;
}

export function toMcpResult(result: ToolResult): {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
} {
  return {
    content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
    isError: result.success === false ? true : undefined,
  };
}

export type { ZodTypeAny };
