import { promises as fs } from 'node:fs';
import { dirname, isAbsolute, join, normalize, resolve, sep } from 'node:path';

import { z } from 'zod';

import type { NexusModule } from '../../src/types.js';
import { ok, fail } from '../../src/types.js';

const ConfigSchema = z.object({
  enabled: z.boolean().optional().default(true),
  allowedDirs: z
    .array(z.string())
    .default([])
    .describe('Absolute paths the module may read/write. Required for any operation.'),
  maxFileBytes: z.number().int().positive().default(10 * 1024 * 1024),
  allowDelete: z.boolean().default(true),
  allowWrite: z.boolean().default(true),
});

type Config = z.infer<typeof ConfigSchema>;

class PathError extends Error {
  code = 'PATH_DENIED';
}

function resolveSafe(input: string, allowedDirs: string[]): string {
  if (!input || typeof input !== 'string') {
    throw new PathError('path must be a non-empty string');
  }
  if (!isAbsolute(input)) {
    throw new PathError('path must be absolute');
  }
  const normalized = normalize(input);
  if (allowedDirs.length === 0) {
    throw new PathError('no allowedDirs configured for filesystem module');
  }
  const allowed = allowedDirs.some((dir) => {
    const root = normalize(dir);
    const withSep = root.endsWith(sep) ? root : root + sep;
    return normalized === root || normalized.startsWith(withSep);
  });
  if (!allowed) {
    throw new PathError(`path ${normalized} is outside allowedDirs`);
  }
  return normalized;
}

const filesystemModule: NexusModule<Config> = {
  name: 'filesystem',
  version: '1.0.0',
  description:
    'Sandboxed filesystem operations. All paths must be absolute and inside `allowedDirs` from the module config.',
  configSchema: ConfigSchema,

  register(server, config, services) {
    const log = services.logger.child({ module: 'filesystem' });

    const allowedDirs = (config.allowedDirs ?? []).map((d) => normalize(resolve(d)));
    if (allowedDirs.length === 0) {
      log.warn(
        'filesystem module has no allowedDirs configured; every call will fail until you set them in modules/filesystem/config.yaml',
      );
    }

    server.tool(
      'filesystem.read_file',
      'Read a file from disk and return its contents. Returns text by default; pass `encoding: "base64"` for binary. Path must be absolute and inside allowedDirs.',
      {
        path: z.string().describe('Absolute path to the file.'),
        encoding: z
          .enum(['utf8', 'base64'])
          .optional()
          .default('utf8')
          .describe('utf8 returns text; base64 returns base64-encoded binary.'),
        maxBytes: z
          .number()
          .int()
          .positive()
          .optional()
          .describe('Optional cap; defaults to module maxFileBytes.'),
      },
      async (input) => {
        try {
          const params = input as { path: string; encoding?: 'utf8' | 'base64'; maxBytes?: number };
          const safe = resolveSafe(params.path, allowedDirs);
          const stat = await fs.stat(safe);
          if (!stat.isFile()) return fail(`${safe} is not a file`);
          const cap = params.maxBytes ?? config.maxFileBytes;
          if (stat.size > cap) {
            return fail(`file is ${stat.size} bytes, exceeds cap ${cap}`, 'TOO_LARGE');
          }
          const data = await fs.readFile(safe);
          const encoding = params.encoding ?? 'utf8';
          return ok({
            path: safe,
            size: stat.size,
            encoding,
            content: encoding === 'utf8' ? data.toString('utf8') : data.toString('base64'),
          });
        } catch (error) {
          return fail(toMessage(error), errCode(error));
        }
      },
    );

    server.tool(
      'filesystem.write_file',
      'Write content to a file. Creates parent directories if missing. Pass `encoding: "base64"` to write binary. Set `overwrite: false` to fail if the file exists.',
      {
        path: z.string().describe('Absolute path to the file.'),
        content: z.string().describe('Content to write.'),
        encoding: z.enum(['utf8', 'base64']).optional().default('utf8'),
        overwrite: z.boolean().optional().default(true),
      },
      async (input) => {
        try {
          if (!config.allowWrite) return fail('write disabled by config', 'WRITE_DISABLED');
          const params = input as {
            path: string;
            content: string;
            encoding?: 'utf8' | 'base64';
            overwrite?: boolean;
          };
          const safe = resolveSafe(params.path, allowedDirs);
          if (params.overwrite === false) {
            try {
              await fs.access(safe);
              return fail(`${safe} already exists and overwrite=false`, 'EXISTS');
            } catch {
              /* ok */
            }
          }
          await fs.mkdir(dirname(safe), { recursive: true });
          const buf =
            (params.encoding ?? 'utf8') === 'base64'
              ? Buffer.from(params.content, 'base64')
              : Buffer.from(params.content, 'utf8');
          await fs.writeFile(safe, buf);
          return ok({ path: safe, bytesWritten: buf.length });
        } catch (error) {
          return fail(toMessage(error), errCode(error));
        }
      },
    );

    server.tool(
      'filesystem.list_directory',
      'List entries in a directory with name, type (file/directory), size, and modified time. Returns at most `limit` entries.',
      {
        path: z.string().describe('Absolute path to a directory.'),
        limit: z.number().int().positive().max(5000).optional().default(500),
      },
      async (input) => {
        try {
          const params = input as { path: string; limit?: number };
          const safe = resolveSafe(params.path, allowedDirs);
          const dirents = await fs.readdir(safe, { withFileTypes: true });
          const limit = params.limit ?? 500;
          const sliced = dirents.slice(0, limit);
          const entries = await Promise.all(
            sliced.map(async (d) => {
              const full = join(safe, d.name);
              try {
                const stat = await fs.stat(full);
                return {
                  name: d.name,
                  type: d.isDirectory() ? 'directory' : d.isFile() ? 'file' : 'other',
                  sizeBytes: stat.size,
                  modified: stat.mtime.toISOString(),
                };
              } catch (error) {
                return { name: d.name, type: 'unknown', error: toMessage(error) };
              }
            }),
          );
          return ok({ path: safe, count: dirents.length, returned: entries.length, entries });
        } catch (error) {
          return fail(toMessage(error), errCode(error));
        }
      },
    );

    server.tool(
      'filesystem.file_info',
      'Stat a file or directory: type, size, created/modified timestamps, permissions.',
      { path: z.string().describe('Absolute path.') },
      async (input) => {
        try {
          const safe = resolveSafe((input as { path: string }).path, allowedDirs);
          const stat = await fs.stat(safe);
          return ok({
            path: safe,
            type: stat.isDirectory() ? 'directory' : stat.isFile() ? 'file' : 'other',
            sizeBytes: stat.size,
            createdAt: stat.birthtime.toISOString(),
            modifiedAt: stat.mtime.toISOString(),
            mode: stat.mode.toString(8),
          });
        } catch (error) {
          return fail(toMessage(error), errCode(error));
        }
      },
    );

    server.tool(
      'filesystem.delete_file',
      'Delete a file. Requires `confirm: true` to actually delete. This is irreversible.',
      {
        path: z.string().describe('Absolute path to the file.'),
        confirm: z.boolean().describe('Must be true. Safety guard against accidental deletes.'),
      },
      async (input) => {
        try {
          if (!config.allowDelete) return fail('delete disabled by config', 'DELETE_DISABLED');
          const params = input as { path: string; confirm: boolean };
          if (params.confirm !== true) {
            return fail('delete refused: pass confirm=true to actually delete', 'CONFIRM_REQUIRED');
          }
          const safe = resolveSafe(params.path, allowedDirs);
          const stat = await fs.stat(safe);
          if (!stat.isFile()) return fail(`${safe} is not a file`);
          await fs.unlink(safe);
          return ok({ path: safe, deleted: true });
        } catch (error) {
          return fail(toMessage(error), errCode(error));
        }
      },
    );

    server.tool(
      'filesystem.search_files',
      'Recursively search for files by name pattern (substring match) under a directory. Returns matching paths.',
      {
        path: z.string().describe('Absolute path to the directory to search under.'),
        pattern: z
          .string()
          .describe('Substring to match against file names (case-insensitive).'),
        maxResults: z.number().int().positive().max(1000).optional().default(100),
      },
      async (input) => {
        try {
          const params = input as { path: string; pattern: string; maxResults?: number };
          const safe = resolveSafe(params.path, allowedDirs);
          const limit = params.maxResults ?? 100;
          const lower = params.pattern.toLowerCase();
          const matches: string[] = [];
          await walk(safe, (full, name) => {
            if (matches.length >= limit) return false;
            if (name.toLowerCase().includes(lower)) matches.push(full);
            return true;
          });
          return ok({ path: safe, pattern: params.pattern, count: matches.length, matches });
        } catch (error) {
          return fail(toMessage(error), errCode(error));
        }
      },
    );
  },

  async healthCheck() {
    return { healthy: true };
  },
};

async function walk(
  root: string,
  visit: (fullPath: string, name: string) => boolean,
): Promise<void> {
  const stack: string[] = [root];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    let dirents: import('node:fs').Dirent[];
    try {
      dirents = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const d of dirents) {
      const full = join(dir, d.name);
      if (d.isDirectory()) {
        stack.push(full);
      } else if (d.isFile()) {
        const cont = visit(full, d.name);
        if (!cont) return;
      }
    }
  }
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errCode(error: unknown): string | undefined {
  if (error instanceof PathError) return error.code;
  if (error instanceof Error && 'code' in error) return String((error as { code: unknown }).code);
  return undefined;
}

export default filesystemModule;
export { filesystemModule };
