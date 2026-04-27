import { describe, it, expect } from 'vitest';

import { safeChildToolName, slugServerId } from '../index.js';

describe('mcp-bridge helpers', () => {
  it('slugServerId normalizes ids', () => {
    expect(slugServerId('My Git!')).toBe('my-git');
    expect(slugServerId('___')).toBe('server');
  });

  it('safeChildToolName strips unsafe characters', () => {
    expect(safeChildToolName('foo/bar')).toBe('foo_bar');
    expect(safeChildToolName('a.b-c_1')).toBe('a.b-c_1');
  });
});
