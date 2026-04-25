import { describe, it, expect, vi } from 'vitest';
import pino from 'pino';

import proxmoxModule from '../index.js';
import { ToolRegistrar } from '../../../src/tool-registry.js';
import { RateLimiter } from '../../../src/utils/rate-limiter.js';
import { EventBus } from '../../../src/utils/event-bus.js';
import { HttpClient } from '../../../src/utils/http-client.js';
import type { SharedServices } from '../../../src/types.js';

const silent = pino({ level: 'silent' });
const ctx = { client: { id: 'c', role: 'admin' }, toolName: '', module: 'proxmox', startedAt: 0 };

interface Response {
  status?: number;
  ok?: boolean;
  data?: unknown;
}

function makeServices(responses: Response[]) {
  const http = new HttpClient(silent);
  const calls: Array<{ url: string; method?: string; headers?: Record<string, string> }> = [];
  vi.spyOn(http, 'request').mockImplementation(async (url, opts) => {
    calls.push({ url, method: opts?.method, headers: opts?.headers });
    const next = responses.shift() ?? { status: 200, ok: true, data: { data: {} } };
    return {
      status: next.status ?? 200,
      ok: next.ok ?? true,
      headers: {},
      data: next.data as never,
      raw: '',
    };
  });

  const services: SharedServices = {
    logger: silent,
    config: {} as never,
    secrets: {} as never,
    rateLimiter: new RateLimiter({ default: { requestsPerMinute: 600, burst: 60 }, modules: {} }),
    eventBus: new EventBus(silent),
    httpClient: http,
    registry: () => [],
  };
  return { services, calls };
}

async function setup(responses: Response[]) {
  const { services, calls } = makeServices(responses);
  const registrar = new ToolRegistrar({
    module: 'proxmox',
    logger: silent,
    rateLimiter: services.rateLimiter,
  });
  await proxmoxModule.register(
    registrar,
    {
      enabled: true,
      baseUrl: 'https://proxmox.test:8006',
      tokenId: 'root@pam!nexus',
      tokenSecret: 'secret-uuid',
      rejectUnauthorized: true,
      defaultNode: 'pve',
      timeoutMs: 5000,
    },
    services,
  );
  return { tools: registrar.tools, services, calls };
}

describe('proxmox module', () => {
  it('list_nodes sends auth header and unwraps data', async () => {
    const { tools, calls } = await setup([
      { ok: true, data: { data: [{ node: 'pve', status: 'online' }] } },
    ]);
    const tool = tools.find((t) => t.name === 'proxmox.list_nodes')!;
    const result = await tool.handler({}, ctx);
    expect(result.success).toBe(true);
    if (result.success) {
      expect((result.data as { count: number }).count).toBe(1);
    }
    expect(calls[0]?.url).toBe('https://proxmox.test:8006/api2/json/nodes');
    expect(calls[0]?.headers?.Authorization).toMatch(/^PVEAPIToken=root@pam!nexus=secret-uuid$/);
  });

  it('list_vms uses defaultNode when none provided', async () => {
    const { tools, calls } = await setup([{ ok: true, data: { data: [] } }]);
    const tool = tools.find((t) => t.name === 'proxmox.list_vms')!;
    const result = await tool.handler({}, ctx);
    expect(result.success).toBe(true);
    expect(calls[0]?.url).toContain('/nodes/pve/qemu');
  });

  it('start_vm requires confirm', async () => {
    const { tools } = await setup([]);
    const tool = tools.find((t) => t.name === 'proxmox.start_vm')!;
    const result = await tool.handler({ vmid: 100, confirm: false }, ctx);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('CONFIRM_REQUIRED');
  });

  it('stop_vm with confirm POSTs to /status/stop', async () => {
    const { tools, calls } = await setup([{ ok: true, data: { data: 'UPID:pve:abc' } }]);
    const tool = tools.find((t) => t.name === 'proxmox.stop_vm')!;
    const result = await tool.handler({ vmid: 100, confirm: true }, ctx);
    expect(result.success).toBe(true);
    if (result.success) {
      expect((result.data as { taskId: string }).taskId).toBe('UPID:pve:abc');
    }
    expect(calls[0]?.url).toContain('/nodes/pve/qemu/100/status/stop');
    expect(calls[0]?.method).toBe('POST');
  });

  it('reports failure on non-2xx', async () => {
    const { tools } = await setup([{ ok: false, status: 401, data: {} }]);
    const tool = tools.find((t) => t.name === 'proxmox.list_nodes')!;
    const result = await tool.handler({}, ctx);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toMatch(/HTTP 401/);
  });

  it('rejects when no node provided and no defaultNode', async () => {
    const { services } = makeServices([]);
    const registrar = new ToolRegistrar({
      module: 'proxmox',
      logger: silent,
      rateLimiter: services.rateLimiter,
    });
    await proxmoxModule.register(
      registrar,
      {
        enabled: true,
        baseUrl: 'https://proxmox.test:8006',
        tokenId: 'a',
        tokenSecret: 'b',
        rejectUnauthorized: true,
        timeoutMs: 5000,
      },
      services,
    );
    const tool = registrar.tools.find((t) => t.name === 'proxmox.list_vms')!;
    const result = await tool.handler({}, ctx);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('NODE_REQUIRED');
  });
});
