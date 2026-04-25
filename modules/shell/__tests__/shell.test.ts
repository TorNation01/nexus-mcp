import { describe, it, expect } from 'vitest';
import pino from 'pino';

import shellModule, { validateArgs } from '../index.js';
import { ToolRegistrar } from '../../../src/tool-registry.js';
import { RateLimiter } from '../../../src/utils/rate-limiter.js';
import type { SharedServices } from '../../../src/types.js';

const silent = pino({ level: 'silent' });
const ctx = { client: { id: 'c', role: 'admin' }, toolName: '', module: 'shell', startedAt: 0 };
const isWindows = process.platform === 'win32';

function makeServices(): SharedServices {
  return {
    logger: silent,
    config: {} as never,
    secrets: {} as never,
    rateLimiter: new RateLimiter({ default: { requestsPerMinute: 600, burst: 60 }, modules: {} }),
    eventBus: {} as never,
    httpClient: {} as never,
    registry: () => [],
  };
}

async function setup(commands: Array<{
  command: string;
  allowedArgs?: string[];
  allowAnyTrailing?: boolean;
  timeoutMs?: number;
  description?: string;
}>) {
  const services = makeServices();
  const registrar = new ToolRegistrar({
    module: 'shell',
    logger: silent,
    rateLimiter: services.rateLimiter,
  });
  await shellModule.register(
    registrar,
    {
      enabled: true,
      defaultTimeoutMs: 5000,
      maxOutputBytes: 1_000_000,
      allowedCommands: commands.map((c) => ({
        command: c.command,
        description: c.description,
        allowedArgs: c.allowedArgs ?? [],
        allowAnyTrailing: c.allowAnyTrailing ?? false,
        timeoutMs: c.timeoutMs ?? 5000,
      })),
    },
    services,
  );
  return registrar.tools.find.bind(registrar.tools);
}

describe('validateArgs', () => {
  const allowed = {
    command: 'foo',
    allowedArgs: ['-l', '-a'],
    allowAnyTrailing: false,
    timeoutMs: 1000,
  };
  it('accepts empty args', () => {
    expect(validateArgs(allowed, []).ok).toBe(true);
  });
  it('accepts whitelisted args', () => {
    expect(validateArgs(allowed, ['-l', '-a']).ok).toBe(true);
  });
  it('rejects non-whitelisted args', () => {
    const r = validateArgs(allowed, ['-l', '--evil']);
    expect(r.ok).toBe(false);
  });
  it('with allowAnyTrailing accepts trailing positional after a known arg', () => {
    const r = validateArgs(
      { ...allowed, allowAnyTrailing: true },
      ['-l', '/some/path'],
    );
    expect(r.ok).toBe(true);
  });
  it('with allowAnyTrailing rejects shell metacharacters', () => {
    const r = validateArgs(
      { ...allowed, allowAnyTrailing: true },
      ['-l', '/tmp; rm -rf /'],
    );
    expect(r.ok).toBe(false);
  });
});

describe('shell.list_commands', () => {
  it('returns the configured commands', async () => {
    const find = await setup([
      { command: 'echo', allowedArgs: [], allowAnyTrailing: true },
      { command: 'pwd' },
    ]);
    const tool = find((t) => t.name === 'shell.list_commands')!;
    const result = await tool.handler({}, ctx);
    expect(result.success).toBe(true);
    if (result.success) {
      const data = result.data as { count: number; commands: Array<{ command: string }> };
      expect(data.count).toBe(2);
      expect(data.commands.map((c) => c.command).sort()).toEqual(['echo', 'pwd']);
    }
  });
});

describe('shell.execute', () => {
  it('rejects non-whitelisted commands', async () => {
    const find = await setup([{ command: 'echo' }]);
    const tool = find((t) => t.name === 'shell.execute')!;
    const result = await tool.handler({ command: 'rm', args: [] }, ctx);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('COMMAND_DENIED');
  });

  it('rejects non-whitelisted args', async () => {
    const find = await setup([{ command: 'echo', allowedArgs: ['-n'] }]);
    const tool = find((t) => t.name === 'shell.execute')!;
    const result = await tool.handler({ command: 'echo', args: ['--evil'] }, ctx);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('ARGS_DENIED');
  });

  it.skipIf(isWindows)('runs whitelisted command and captures stdout', async () => {
    const find = await setup([
      { command: 'echo', allowedArgs: [], allowAnyTrailing: true },
    ]);
    const tool = find((t) => t.name === 'shell.execute')!;
    const result = await tool.handler({ command: 'echo', args: ['hello'] }, ctx);
    expect(result.success).toBe(true);
    if (result.success) {
      const data = result.data as { exitCode: number; stdout: string };
      expect(data.exitCode).toBe(0);
      expect(data.stdout.trim()).toBe('hello');
    }
  });

  it.skipIf(isWindows)('enforces timeout', async () => {
    const find = await setup([
      { command: 'sleep', allowedArgs: [], allowAnyTrailing: true, timeoutMs: 200 },
    ]);
    const tool = find((t) => t.name === 'shell.execute')!;
    const result = await tool.handler({ command: 'sleep', args: ['5'] }, ctx);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toMatch(/timed out/);
      expect(result.code).toBe('EXEC_ERROR');
    }
  }, 15000);

  it('reports EXEC_ERROR when binary is missing', async () => {
    const find = await setup([
      {
        command: 'this-command-definitely-does-not-exist-anywhere-on-the-system',
        allowedArgs: [],
      },
    ]);
    const tool = find((t) => t.name === 'shell.execute')!;
    const result = await tool.handler({
      command: 'this-command-definitely-does-not-exist-anywhere-on-the-system',
      args: [],
    }, ctx);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('EXEC_ERROR');
  });
});
