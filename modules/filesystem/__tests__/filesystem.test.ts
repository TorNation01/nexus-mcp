import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import pino from 'pino';

import filesystemModule from '../index.js';
import { ToolRegistrar } from '../../../src/tool-registry.js';
import { RateLimiter } from '../../../src/utils/rate-limiter.js';
import type { SharedServices } from '../../../src/types.js';

const silent = pino({ level: 'silent' });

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

const ctx = { client: { id: 'c', role: 'admin' }, toolName: '', module: 'filesystem', startedAt: 0 };

describe('filesystem module', () => {
  let dir: string;
  let outsideDir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'nexus-fs-'));
    outsideDir = mkdtempSync(join(tmpdir(), 'nexus-fs-outside-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(outsideDir, { recursive: true, force: true });
  });

  async function setup(allowed: string[] = [resolve(dir)]) {
    const services = makeServices();
    const registrar = new ToolRegistrar({
      module: 'filesystem',
      logger: silent,
      rateLimiter: services.rateLimiter,
    });
    await filesystemModule.register(
      registrar,
      {
        enabled: true,
        allowedDirs: allowed,
        maxFileBytes: 10_000,
        allowDelete: true,
        allowWrite: true,
      },
      services,
    );
    const get = (name: string) => registrar.tools.find((t) => t.name === name)!;
    return { get };
  }

  it('reads and writes a file inside allowedDirs', async () => {
    const { get } = await setup();
    const filePath = join(dir, 'hello.txt');
    const wr = await get('filesystem.write_file').handler(
      { path: filePath, content: 'world' },
      ctx,
    );
    expect(wr.success).toBe(true);

    const rd = await get('filesystem.read_file').handler({ path: filePath }, ctx);
    expect(rd.success).toBe(true);
    if (rd.success) {
      expect((rd.data as { content: string }).content).toBe('world');
    }
  });

  it('rejects relative paths', async () => {
    const { get } = await setup();
    const result = await get('filesystem.read_file').handler({ path: 'hello.txt' }, ctx);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('PATH_DENIED');
  });

  it('rejects path traversal attempts', async () => {
    const { get } = await setup();
    const traversal = join(dir, '..', 'escape.txt');
    const result = await get('filesystem.read_file').handler({ path: traversal }, ctx);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('PATH_DENIED');
  });

  it('rejects paths outside allowedDirs', async () => {
    const { get } = await setup([resolve(dir)]);
    const result = await get('filesystem.read_file').handler(
      { path: join(outsideDir, 'x.txt') },
      ctx,
    );
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('PATH_DENIED');
  });

  it('refuses delete without confirm', async () => {
    const { get } = await setup();
    const filePath = join(dir, 'doomed.txt');
    writeFileSync(filePath, 'x');
    const result = await get('filesystem.delete_file').handler(
      { path: filePath, confirm: false },
      ctx,
    );
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('CONFIRM_REQUIRED');
  });

  it('deletes when confirm=true', async () => {
    const { get } = await setup();
    const filePath = join(dir, 'doomed.txt');
    writeFileSync(filePath, 'x');
    const result = await get('filesystem.delete_file').handler(
      { path: filePath, confirm: true },
      ctx,
    );
    expect(result.success).toBe(true);
  });

  it('lists directory entries', async () => {
    const { get } = await setup();
    writeFileSync(join(dir, 'a.txt'), 'a');
    mkdirSync(join(dir, 'sub'));
    const result = await get('filesystem.list_directory').handler({ path: dir }, ctx);
    expect(result.success).toBe(true);
    if (result.success) {
      const data = result.data as { entries: Array<{ name: string; type: string }> };
      const names = data.entries.map((e) => e.name).sort();
      expect(names).toEqual(['a.txt', 'sub']);
    }
  });

  it('caps reads above maxFileBytes', async () => {
    const { get } = await setup();
    const filePath = join(dir, 'big.bin');
    writeFileSync(filePath, Buffer.alloc(20_000));
    const result = await get('filesystem.read_file').handler({ path: filePath }, ctx);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('TOO_LARGE');
  });

  it('search_files matches by substring', async () => {
    const { get } = await setup();
    writeFileSync(join(dir, 'alpha.log'), '');
    writeFileSync(join(dir, 'beta.txt'), '');
    mkdirSync(join(dir, 'sub'));
    writeFileSync(join(dir, 'sub', 'alpha-2.log'), '');
    const result = await get('filesystem.search_files').handler(
      { path: dir, pattern: 'alpha' },
      ctx,
    );
    expect(result.success).toBe(true);
    if (result.success) {
      const data = result.data as { matches: string[] };
      expect(data.matches.length).toBe(2);
    }
  });

  it('fails with PATH_DENIED when no allowedDirs configured', async () => {
    const { get } = await setup([]);
    const result = await get('filesystem.read_file').handler({ path: '/etc/passwd' }, ctx);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('PATH_DENIED');
  });
});
