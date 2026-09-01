import { spawn } from 'node:child_process';

import { z } from 'zod';

import type { NexusModule } from '../../src/types.js';
import { ok, fail } from '../../src/types.js';

const AllowedCommandSchema = z.object({
  command: z.string().min(1).describe('Executable name. Looked up via PATH.'),
  description: z.string().optional(),
  allowedArgs: z
    .array(z.string())
    .default([])
    .describe('Whitelist of literal argument values. Empty array = no args allowed.'),
  allowAnyTrailing: z
    .boolean()
    .default(false)
    .describe('If true, additional positional args after the whitelisted set are accepted.'),
  timeoutMs: z.number().int().positive().default(30_000),
});

const ConfigSchema = z.object({
  enabled: z.boolean().optional().default(true),
  allowedCommands: z.array(AllowedCommandSchema).default([]),
  defaultTimeoutMs: z.number().int().positive().default(30_000),
  maxOutputBytes: z.number().int().positive().default(1_048_576),
});

type Config = z.infer<typeof ConfigSchema>;
type Allowed = z.infer<typeof AllowedCommandSchema>;

const shellModule: NexusModule<Config> = {
  name: 'shell',
  version: '1.0.0',
  description:
    'Execute pre-approved shell commands. Only commands in `allowedCommands` can run; arguments are validated against each command\'s allow-list.',
  configSchema: ConfigSchema,

  register(server, config, services) {
    const log = services.logger.child({ module: 'shell' });
    const cmdMap = new Map<string, Allowed>();
    for (const c of config.allowedCommands ?? []) cmdMap.set(c.command, c);

    if (cmdMap.size === 0) {
      log.warn('shell module loaded with no allowedCommands; every execute call will be denied');
    }

    server.tool(
      'shell.list_commands',
      'List the shell commands this module is allowed to run, with descriptions and allowed arguments.',
      {},
      async () => {
        return ok({
          count: cmdMap.size,
          commands: Array.from(cmdMap.values()).map((c) => ({
            command: c.command,
            description: c.description,
            allowedArgs: c.allowedArgs,
            allowAnyTrailing: c.allowAnyTrailing,
            timeoutMs: c.timeoutMs,
          })),
        });
      },
    );

    server.tool(
      'shell.execute',
      'Execute a whitelisted shell command. Returns stdout, stderr, and exit code. Times out after the command\'s configured timeout (default 30s). Use `shell.list_commands` first to see what is allowed.',
      {
        command: z.string().describe('Executable name (must be in the allow-list).'),
        args: z.array(z.string()).optional().default([]).describe('Arguments to pass.'),
        timeoutMs: z.number().int().positive().optional().describe('Override timeout for this call.'),
      },
      async (input) => {
        const params = input as { command: string; args?: string[]; timeoutMs?: number };
        const allowed = cmdMap.get(params.command);
        if (!allowed) {
          return fail(`command "${params.command}" is not whitelisted`, 'COMMAND_DENIED');
        }
        const args = params.args ?? [];
        const validation = validateArgs(allowed, args);
        if (!validation.ok) {
          return fail(validation.reason, 'ARGS_DENIED');
        }
        const timeout = params.timeoutMs ?? allowed.timeoutMs ?? config.defaultTimeoutMs;

        try {
          const result = await runProcess(allowed.command, args, timeout, config.maxOutputBytes);
          return ok({
            command: allowed.command,
            args,
            exitCode: result.exitCode,
            signal: result.signal,
            stdout: result.stdout,
            stderr: result.stderr,
            durationMs: result.durationMs,
            truncated: result.truncated,
          });
        } catch (error) {
          return fail(error instanceof Error ? error.message : String(error), 'EXEC_ERROR');
        }
      },
    );
  },

  async healthCheck() {
    return { healthy: true };
  },
};

interface ValidationOk {
  ok: true;
}
interface ValidationFail {
  ok: false;
  reason: string;
}

function validateArgs(allowed: Allowed, args: string[]): ValidationOk | ValidationFail {
  if (args.length === 0) return { ok: true };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? '';
    if (!allowed.allowedArgs.includes(arg)) {
      const consumedSoFar = i;
      if (allowed.allowAnyTrailing && (allowed.allowedArgs.length === 0 || consumedSoFar > 0)) {
        const rest = args.slice(consumedSoFar);
        for (const r of rest) {
          if (containsShellMeta(r)) {
            return { ok: false, reason: `argument "${r}" contains shell metacharacter` };
          }
        }
        return { ok: true };
      }
      return { ok: false, reason: `argument "${arg}" is not whitelisted for ${allowed.command}` };
    }
  }
  return { ok: true };
}

function containsShellMeta(s: string): boolean {
  return /[;&|`$<>(){}[\]\\!*?~\n\r]/.test(s);
}

interface ProcessResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  durationMs: number;
  truncated: boolean;
}

function runProcess(
  command: string,
  args: string[],
  timeoutMs: number,
  maxOutputBytes: number,
): Promise<ProcessResult> {
  return new Promise((resolveResult, rejectResult) => {
    const started = Date.now();
    const child = spawn(command, args, { shell: false });
    let stdout = '';
    let stderr = '';
    let truncated = false;
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      setTimeout(() => {
        if (!child.killed) child.kill('SIGKILL');
      }, 2000);
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      if (stdout.length + chunk.length > maxOutputBytes) {
        const allowed = maxOutputBytes - stdout.length;
        if (allowed > 0) stdout += chunk.subarray(0, allowed).toString('utf8');
        truncated = true;
        return;
      }
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length + chunk.length > maxOutputBytes) {
        const allowed = maxOutputBytes - stderr.length;
        if (allowed > 0) stderr += chunk.subarray(0, allowed).toString('utf8');
        truncated = true;
        return;
      }
      stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      rejectResult(err);
    });

    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (timedOut) {
        rejectResult(new Error(`command timed out after ${timeoutMs}ms`));
        return;
      }
      resolveResult({
        stdout,
        stderr,
        exitCode: code,
        signal,
        durationMs: Date.now() - started,
        truncated,
      });
    });
  });
}

export default shellModule;
export { shellModule, validateArgs };
