import { z } from 'zod';

import type { NexusModule } from '../../src/types.js';
import { ok, fail } from '../../src/types.js';
import type { HttpClient } from '../../src/utils/http-client.js';

const ConfigSchema = z.object({
  enabled: z.boolean().optional().default(true),
  baseUrl: z.string().url().describe('e.g. https://proxmox.lan:8006'),
  tokenId: z.string().describe('user@realm!tokenid (e.g. root@pam!nexus)'),
  tokenSecret: z.string().describe('Token secret (UUID). Use ${PROXMOX_TOKEN_SECRET}.'),
  rejectUnauthorized: z.boolean().default(true),
  defaultNode: z.string().optional().describe('Optional default node to target when omitted.'),
  timeoutMs: z.number().int().positive().default(15_000),
});

type Config = z.infer<typeof ConfigSchema>;

const proxmoxModule: NexusModule<Config> = {
  name: 'proxmox',
  version: '1.0.0',
  description:
    'Proxmox VE cluster management via the REST API. Read-only by default; destructive ops require confirm: true. Auth via API token only.',
  configSchema: ConfigSchema,

  register(server, config, services) {
    const log = services.logger.child({ module: 'proxmox' });
    const baseUrl = config.baseUrl.replace(/\/$/, '');
    const authHeader = `PVEAPIToken=${config.tokenId}=${config.tokenSecret}`;

    const call = async <T>(
      method: 'GET' | 'POST' | 'PUT' | 'DELETE',
      path: string,
      body?: Record<string, unknown>,
    ): Promise<T> => {
      const url = `${baseUrl}/api2/json${path}`;
      const response = await services.httpClient.request<{ data: T }>(url, {
        method,
        headers: { Authorization: authHeader },
        body,
        timeoutMs: config.timeoutMs,
      });
      if (!response.ok) {
        throw new Error(`Proxmox HTTP ${response.status}: ${truncate(response.raw, 240)}`);
      }
      return response.data.data;
    };

    server.tool(
      'proxmox.list_nodes',
      'List Proxmox nodes in the cluster (id, status, uptime, cpu/mem usage).',
      {},
      async () => {
        try {
          const nodes = await call<Array<Record<string, unknown>>>('GET', '/nodes');
          return ok({ count: nodes.length, nodes });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'proxmox.cluster_status',
      'Cluster-wide status (quorum, nodes, type=cluster|node).',
      {},
      async () => {
        try {
          const status = await call<Array<Record<string, unknown>>>('GET', '/cluster/status');
          return ok(status);
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'proxmox.list_vms',
      'List QEMU VMs on a node (vmid, name, status, cpu, mem, uptime).',
      { node: z.string().optional() },
      async (input) => {
        try {
          const node = pickNode(input as { node?: string }, config);
          if (!node) return fail('node is required (or set defaultNode in config)', 'NODE_REQUIRED');
          const vms = await call<Array<Record<string, unknown>>>('GET', `/nodes/${node}/qemu`);
          return ok({ node, count: vms.length, vms });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'proxmox.list_containers',
      'List LXC containers on a node.',
      { node: z.string().optional() },
      async (input) => {
        try {
          const node = pickNode(input as { node?: string }, config);
          if (!node) return fail('node is required', 'NODE_REQUIRED');
          const cts = await call<Array<Record<string, unknown>>>('GET', `/nodes/${node}/lxc`);
          return ok({ node, count: cts.length, containers: cts });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'proxmox.vm_status',
      'Detailed status for a single VM (vmid). Reads /current.',
      {
        vmid: z.number().int().positive(),
        node: z.string().optional(),
        type: z.enum(['qemu', 'lxc']).optional().default('qemu'),
      },
      async (input) => {
        try {
          const params = input as { vmid: number; node?: string; type?: 'qemu' | 'lxc' };
          const node = pickNode(params, config);
          if (!node) return fail('node is required', 'NODE_REQUIRED');
          const type = params.type ?? 'qemu';
          const status = await call<Record<string, unknown>>(
            'GET',
            `/nodes/${node}/${type}/${params.vmid}/status/current`,
          );
          return ok({ node, vmid: params.vmid, type, status });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    const lifecycle = (action: 'start' | 'stop' | 'reboot' | 'shutdown'): void => {
      server.tool(
        `proxmox.${action}_vm`,
        `${capitalize(action)} a VM. Requires confirm: true.`,
        {
          vmid: z.number().int().positive(),
          node: z.string().optional(),
          type: z.enum(['qemu', 'lxc']).optional().default('qemu'),
          confirm: z.boolean().describe('Must be true to apply.'),
        },
        async (input) => {
          try {
            const params = input as {
              vmid: number;
              node?: string;
              type?: 'qemu' | 'lxc';
              confirm: boolean;
            };
            if (params.confirm !== true) return fail('confirm=true required', 'CONFIRM_REQUIRED');
            const node = pickNode(params, config);
            if (!node) return fail('node is required', 'NODE_REQUIRED');
            const type = params.type ?? 'qemu';
            const taskId = await call<string>(
              'POST',
              `/nodes/${node}/${type}/${params.vmid}/status/${action}`,
            );
            log.info({ node, vmid: params.vmid, action, taskId }, 'lifecycle action submitted');
            return ok({ node, vmid: params.vmid, action, taskId });
          } catch (error) {
            return fail(toMessage(error));
          }
        },
      );
    };
    lifecycle('start');
    lifecycle('stop');
    lifecycle('reboot');
    lifecycle('shutdown');

    server.tool(
      'proxmox.task_status',
      'Read the status of a Proxmox task (UPID).',
      {
        node: z.string().optional(),
        upid: z.string().describe('Task UPID returned from a lifecycle call.'),
      },
      async (input) => {
        try {
          const params = input as { node?: string; upid: string };
          const node = pickNode(params, config);
          if (!node) return fail('node is required', 'NODE_REQUIRED');
          const status = await call<Record<string, unknown>>(
            'GET',
            `/nodes/${node}/tasks/${encodeURIComponent(params.upid)}/status`,
          );
          return ok(status);
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );
  },

  async healthCheck() {
    return { healthy: true };
  },
};

function pickNode(input: { node?: string }, config: Config): string | undefined {
  return input.node ?? config.defaultNode;
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export type { HttpClient };
export default proxmoxModule;
export { proxmoxModule };
