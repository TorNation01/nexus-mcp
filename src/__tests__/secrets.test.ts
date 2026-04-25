import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, it, expect, beforeEach, afterEach } from 'vitest';

import { SecretsManager } from '../utils/secrets.js';

describe('SecretsManager', () => {
  let tmpDir: string;
  let envPath: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'nexus-secrets-'));
    envPath = join(tmpDir, '.env');
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('loads values from .env', () => {
    writeFileSync(envPath, 'API_KEY=abc123\nOTHER=hello world\n');
    const s = new SecretsManager(envPath);
    expect(s.get('API_KEY')).toBe('abc123');
    expect(s.get('OTHER')).toBe('hello world');
  });

  it('falls back to process.env when .env missing', () => {
    process.env.NEXUS_TEST_FALLBACK = 'from-env';
    try {
      const s = new SecretsManager(join(tmpDir, 'nonexistent.env'));
      expect(s.get('NEXUS_TEST_FALLBACK')).toBe('from-env');
    } finally {
      delete process.env.NEXUS_TEST_FALLBACK;
    }
  });

  it('require throws when key absent', () => {
    writeFileSync(envPath, '');
    const s = new SecretsManager(envPath);
    expect(() => s.require('MISSING')).toThrow(/MISSING/);
  });

  it('resolveString substitutes ${VAR} references', () => {
    writeFileSync(envPath, 'TOKEN=xyz\nHOST=example.com');
    const s = new SecretsManager(envPath);
    expect(s.resolveString('http://${HOST}/api?key=${TOKEN}')).toBe(
      'http://example.com/api?key=xyz',
    );
  });

  it('resolveDeep walks nested objects and arrays', () => {
    writeFileSync(envPath, 'A=1\nB=two');
    const s = new SecretsManager(envPath);
    const input = {
      a: '${A}',
      list: ['${B}', { nested: '${A}-${B}' }],
      keep: 42,
    };
    expect(s.resolveDeep(input)).toEqual({
      a: '1',
      list: ['two', { nested: '1-two' }],
      keep: 42,
    });
  });

  it('replaces undefined references with empty string', () => {
    writeFileSync(envPath, '');
    const s = new SecretsManager(envPath);
    expect(s.resolveString('x=${MISSING}')).toBe('x=');
  });
});
