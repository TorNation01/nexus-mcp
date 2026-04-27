import { describe, it, expect, vi } from 'vitest';
import pino from 'pino';
import { z } from 'zod';

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import { ToolRegistrar, bindToolsToServer } from '../tool-registry.js';
import { RateLimiter } from '../utils/rate-limiter.js';
import { ok, fail } from '../types.js';

const silent = pino({ level: 'silent' });

describe('ToolRegistrar', () => {
  it('records tool registrations', () => {
    const registrar = new ToolRegistrar({
      module: 'test',
      logger: silent,
      rateLimiter: new RateLimiter({ default: { requestsPerMinute: 60, burst: 10 }, modules: {} }),
    });
    registrar.tool('test.echo', 'echo', { msg: z.string() }, async () => ok({}));
    registrar.tool('test.add', 'add', { a: z.number(), b: z.number() }, async () => ok({}));
    expect(registrar.tools.map((t) => t.name)).toEqual(['test.echo', 'test.add']);
  });

  it('rejects duplicate tool names', () => {
    const registrar = new ToolRegistrar({
      module: 'test',
      logger: silent,
      rateLimiter: new RateLimiter({ default: { requestsPerMinute: 60, burst: 10 }, modules: {} }),
    });
    registrar.tool('test.t', 'desc', {}, async () => ok({}));
    expect(() => registrar.tool('test.t', 'desc', {}, async () => ok({}))).toThrow(/Duplicate/);
  });

  it('allows per-tool module override for RBAC and rate limits', () => {
    const registrar = new ToolRegistrar({
      module: 'mcp-bridge',
      logger: silent,
      rateLimiter: new RateLimiter({ default: { requestsPerMinute: 60, burst: 10 }, modules: {} }),
    });
    registrar.tool('mcp-foo.list', 'desc', {}, async () => ok({}), { module: 'mcp-foo' });
    expect(registrar.tools[0].module).toBe('mcp-foo');
    expect(registrar.tools[0].name).toBe('mcp-foo.list');
  });
});

describe('bindToolsToServer', () => {
  it('skips tools whose module is not permitted', () => {
    const server = new McpServer({ name: 'test', version: '0.0.0' });
    const spy = vi.spyOn(server, 'tool');
    const limiter = new RateLimiter({ default: { requestsPerMinute: 60, burst: 10 }, modules: {} });

    const tools = [
      {
        module: 'allowed',
        name: 'allowed.t',
        description: 'a',
        schema: { x: z.string() },
        handler: async () => ok({}),
      },
      {
        module: 'denied',
        name: 'denied.t',
        description: 'b',
        schema: {},
        handler: async () => ok({}),
      },
    ];

    const bound = bindToolsToServer(server, tools, {
      client: { id: 'c', role: 'r' },
      rateLimiter: limiter,
      logger: silent,
      permittedModules: (m) => m === 'allowed',
    });

    expect(bound).toEqual(['allowed.t']);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('catches handler errors and returns structured failure', async () => {
    const server = new McpServer({ name: 'test', version: '0.0.0' });
    const limiter = new RateLimiter({ default: { requestsPerMinute: 60, burst: 10 }, modules: {} });

    let captured: unknown = null;
    vi.spyOn(server, 'tool').mockImplementation(((..._args: unknown[]) => {
      captured = _args[3];
      return undefined;
    }) as unknown as typeof server.tool);

    bindToolsToServer(
      server,
      [
        {
          module: 'm',
          name: 'm.boom',
          description: 'fails',
          schema: {},
          handler: async () => {
            throw new Error('kaboom');
          },
        },
      ],
      {
        client: { id: 'c', role: 'r' },
        rateLimiter: limiter,
        logger: silent,
        permittedModules: () => true,
      },
    );

    const handler = captured as (input: Record<string, unknown>) => Promise<{
      content: Array<{ type: string; text: string }>;
      isError?: boolean;
    }>;
    const result = await handler({});
    const parsed = JSON.parse(result.content[0]!.text) as { success: boolean; error: string };
    expect(parsed.success).toBe(false);
    expect(parsed.error).toContain('kaboom');
    expect(result.isError).toBe(true);
  });

  it('returns rate limit failure when bucket empty', async () => {
    const server = new McpServer({ name: 'test', version: '0.0.0' });
    const limiter = new RateLimiter({ default: { requestsPerMinute: 60, burst: 1 }, modules: {} });

    let captured: unknown = null;
    vi.spyOn(server, 'tool').mockImplementation(((..._args: unknown[]) => {
      captured = _args[3];
      return undefined;
    }) as unknown as typeof server.tool);

    let calls = 0;
    bindToolsToServer(
      server,
      [
        {
          module: 'm',
          name: 'm.tick',
          description: 't',
          schema: {},
          handler: async () => {
            calls += 1;
            return ok({ calls });
          },
        },
      ],
      {
        client: { id: 'c', role: 'r' },
        rateLimiter: limiter,
        logger: silent,
        permittedModules: () => true,
      },
    );

    const handler = captured as (input: Record<string, unknown>) => Promise<{
      content: Array<{ type: string; text: string }>;
    }>;
    const first = JSON.parse((await handler({})).content[0]!.text) as { success: boolean };
    const second = JSON.parse((await handler({})).content[0]!.text) as {
      success: boolean;
      error: string;
      code?: string;
    };
    expect(first.success).toBe(true);
    expect(second.success).toBe(false);
    expect(second.code).toBe('RATE_LIMITED');
    expect(calls).toBe(1);
  });

  it('failed handler returns ok=false but does not throw', async () => {
    const server = new McpServer({ name: 'test', version: '0.0.0' });
    const limiter = new RateLimiter({ default: { requestsPerMinute: 60, burst: 10 }, modules: {} });

    let captured: unknown = null;
    vi.spyOn(server, 'tool').mockImplementation(((..._args: unknown[]) => {
      captured = _args[3];
      return undefined;
    }) as unknown as typeof server.tool);

    bindToolsToServer(
      server,
      [
        {
          module: 'm',
          name: 'm.bad',
          description: 'returns failure',
          schema: {},
          handler: async () => fail('nope'),
        },
      ],
      {
        client: { id: 'c', role: 'r' },
        rateLimiter: limiter,
        logger: silent,
        permittedModules: () => true,
      },
    );
    const handler = captured as (input: Record<string, unknown>) => Promise<{
      content: Array<{ type: string; text: string }>;
      isError?: boolean;
    }>;
    const r = await handler({});
    expect(r.isError).toBe(true);
  });
});
