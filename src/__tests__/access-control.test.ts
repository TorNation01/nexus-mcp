import { describe, it, expect } from 'vitest';

import { AccessControl } from '../middleware/access-control.js';
import type { NexusConfig } from '../types.js';

function cfg(partial: Partial<NexusConfig>): NexusConfig {
  return {
    server: { host: '0.0.0.0', port: 3100, transport: 'http', logLevel: 'info' },
    clients: [],
    roles: {},
    rateLimits: { default: { requestsPerMinute: 60, burst: 10 }, modules: {} },
    modules: { enabled: [], disabled: [] },
    ...partial,
  } as NexusConfig;
}

describe('AccessControl', () => {
  it('allows prefix wildcard module entries (e.g. mcp-*)', () => {
    const acl = new AccessControl(
      cfg({
        roles: {
          agent: { modules: ['system', 'mcp-*'] },
        },
      }),
    );
    expect(acl.canAccessModule({ id: 'x', role: 'agent' }, 'system')).toBe(true);
    expect(acl.canAccessModule({ id: 'x', role: 'agent' }, 'mcp-foo')).toBe(true);
    expect(acl.canAccessModule({ id: 'x', role: 'agent' }, 'mcp')).toBe(false);
    expect(acl.canAccessModule({ id: 'x', role: 'agent' }, 'telegram')).toBe(false);
  });

  it('denies tools when the role does not include that module', () => {
    const acl = new AccessControl(
      cfg({
        roles: { agent: { modules: ['system'] } },
      }),
    );
    expect(acl.canAccessTool({ id: 'x', role: 'agent' }, 'telegram.send_message')).toBe(false);
  });
});
