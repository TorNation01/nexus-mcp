import { describe, it, expect } from 'vitest';

import { AccessControl } from '../middleware/access-control.js';
import { AuthService } from '../middleware/auth.js';
import type { NexusConfig } from '../types.js';

const baseConfig: NexusConfig = {
  server: { host: '0.0.0.0', port: 3100, transport: 'http', logLevel: 'info' },
  clients: [
    { id: 'admin-c', token: 'admin-token', role: 'admin' },
    { id: 'agent-c', token: 'agent-token', role: 'agent' },
  ],
  roles: {
    admin: { modules: '*' },
    agent: { modules: ['system', 'telegram'] },
  },
  rateLimits: { default: { requestsPerMinute: 60, burst: 10 }, modules: {} },
  modules: { enabled: [], disabled: [] },
};

describe('AuthService', () => {
  it('accepts a valid Bearer token from header', () => {
    const auth = new AuthService(baseConfig);
    const id = auth.authenticate('Bearer admin-token');
    expect(id).toEqual({ id: 'admin-c', role: 'admin' });
  });

  it('rejects missing or malformed headers', () => {
    const auth = new AuthService(baseConfig);
    expect(auth.authenticate(undefined)).toBeNull();
    expect(auth.authenticate('')).toBeNull();
    expect(auth.authenticate('admin-token')).toBeNull();
    expect(auth.authenticate('Basic admin-token')).toBeNull();
  });

  it('rejects unknown tokens', () => {
    const auth = new AuthService(baseConfig);
    expect(auth.authenticate('Bearer wrong')).toBeNull();
  });

  it('authenticateToken validates raw query token', () => {
    const auth = new AuthService(baseConfig);
    expect(auth.authenticateToken('agent-token')?.id).toBe('agent-c');
    expect(auth.authenticateToken(undefined)).toBeNull();
    expect(auth.authenticateToken('nope')).toBeNull();
  });
});

describe('AccessControl', () => {
  const acl = new AccessControl(baseConfig);

  it('admin role can access any module', () => {
    expect(acl.canAccessModule({ id: 'a', role: 'admin' }, 'system')).toBe(true);
    expect(acl.canAccessModule({ id: 'a', role: 'admin' }, 'random')).toBe(true);
  });

  it('agent role honors the explicit module list', () => {
    expect(acl.canAccessModule({ id: 'a', role: 'agent' }, 'system')).toBe(true);
    expect(acl.canAccessModule({ id: 'a', role: 'agent' }, 'telegram')).toBe(true);
    expect(acl.canAccessModule({ id: 'a', role: 'agent' }, 'shell')).toBe(false);
  });

  it('unknown role denies everything', () => {
    expect(acl.canAccessModule({ id: 'a', role: 'ghost' }, 'system')).toBe(false);
  });

  it('extracts module name from dot- and underscore-namespaced tools', () => {
    expect(acl.canAccessTool({ id: 'a', role: 'agent' }, 'telegram.send_message')).toBe(true);
    expect(acl.canAccessTool({ id: 'a', role: 'agent' }, 'shell.execute')).toBe(false);
  });

  it('filterTools returns only permitted tools', () => {
    const tools = ['system.ping', 'telegram.send_message', 'shell.execute', 'proxmox.list_vms'];
    expect(acl.filterTools({ id: 'a', role: 'agent' }, tools)).toEqual([
      'system.ping',
      'telegram.send_message',
    ]);
  });
});
