import { z } from 'zod';
import Docker from 'dockerode';

import type { NexusModule } from '../../src/types.js';
import { ok, fail } from '../../src/types.js';

const ConfigSchema = z.object({
  enabled: z.boolean().optional().default(true),
  socketPath: z.string().optional().describe('Unix socket path. Defaults to /var/run/docker.sock on POSIX.'),
  host: z.string().optional().describe('TCP host (alternative to socketPath).'),
  port: z.number().int().positive().optional(),
  protocol: z.enum(['http', 'https']).optional(),
  defaultLogsTail: z.number().int().positive().default(200),
  maxLogsBytes: z.number().int().positive().default(256 * 1024),
});

type Config = z.infer<typeof ConfigSchema>;

const dockerModule: NexusModule<Config> = {
  name: 'docker',
  version: '1.0.0',
  description:
    'Local Docker engine control via dockerode. Read-only by default; lifecycle ops require confirm: true.',
  configSchema: ConfigSchema,

  register(server, config, services) {
    const log = services.logger.child({ module: 'docker' });
    const docker = new Docker(buildDockerOpts(config));

    server.tool(
      'docker.list_containers',
      'List containers (all=true to include stopped).',
      { all: z.boolean().optional().default(false) },
      async (input) => {
        try {
          const params = input as { all?: boolean };
          const list = await docker.listContainers({ all: params.all ?? false });
          const slim = list.map((c) => ({
            id: c.Id.slice(0, 12),
            name: c.Names?.[0]?.replace(/^\//, ''),
            image: c.Image,
            state: c.State,
            status: c.Status,
            ports: c.Ports?.map((p) => ({ private: p.PrivatePort, public: p.PublicPort, type: p.Type })),
          }));
          return ok({ count: slim.length, containers: slim });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'docker.list_images',
      'List local images (id, repo:tag, size).',
      {},
      async () => {
        try {
          const list = await docker.listImages();
          const slim = list.map((img) => ({
            id: img.Id.replace(/^sha256:/, '').slice(0, 12),
            tags: img.RepoTags ?? [],
            size: img.Size,
            created: img.Created,
          }));
          return ok({ count: slim.length, images: slim });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'docker.container_stats',
      'One-shot CPU/memory/io stats for a container.',
      { id: z.string().describe('Container id or name') },
      async (input) => {
        try {
          const params = input as { id: string };
          const c = docker.getContainer(params.id);
          const stats = (await c.stats({ stream: false })) as unknown as Record<string, unknown>;
          return ok({ id: params.id, stats });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'docker.container_logs',
      'Tail recent logs from a container. Truncated to maxLogsBytes.',
      {
        id: z.string(),
        tail: z.number().int().positive().max(5000).optional(),
        stderr: z.boolean().optional().default(true),
        stdout: z.boolean().optional().default(true),
      },
      async (input) => {
        try {
          const params = input as { id: string; tail?: number; stderr?: boolean; stdout?: boolean };
          const c = docker.getContainer(params.id);
          const buf = (await c.logs({
            stdout: params.stdout ?? true,
            stderr: params.stderr ?? true,
            tail: params.tail ?? config.defaultLogsTail,
            timestamps: true,
            follow: false,
          })) as unknown as Buffer;
          let text = buf.toString('utf8');
          let truncated = false;
          if (text.length > config.maxLogsBytes) {
            text = text.slice(-config.maxLogsBytes);
            truncated = true;
          }
          return ok({ id: params.id, truncated, logs: text });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    const lifecycle = (action: 'start' | 'stop' | 'restart'): void => {
      server.tool(
        `docker.${action}_container`,
        `${capitalize(action)} a container by id or name. Requires confirm: true.`,
        {
          id: z.string(),
          confirm: z.boolean(),
          timeoutSec: z.number().int().min(0).max(120).optional(),
        },
        async (input) => {
          try {
            const params = input as { id: string; confirm: boolean; timeoutSec?: number };
            if (params.confirm !== true) return fail('confirm=true required', 'CONFIRM_REQUIRED');
            const c = docker.getContainer(params.id);
            if (action === 'start') await c.start();
            if (action === 'stop') await c.stop({ t: params.timeoutSec ?? 10 });
            if (action === 'restart') await c.restart({ t: params.timeoutSec ?? 10 });
            log.info({ id: params.id, action }, 'docker lifecycle action applied');
            return ok({ id: params.id, action });
          } catch (error) {
            return fail(toMessage(error));
          }
        },
      );
    };
    lifecycle('start');
    lifecycle('stop');
    lifecycle('restart');

    server.tool(
      'docker.ping',
      'Ping the Docker daemon. Returns "OK" if reachable.',
      {},
      async () => {
        try {
          const reply = await docker.ping();
          return ok({ reachable: true, reply: reply.toString().trim() });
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

function buildDockerOpts(config: Config): Docker.DockerOptions {
  if (config.host) {
    return {
      host: config.host,
      port: config.port,
      protocol: config.protocol ?? 'http',
    };
  }
  if (config.socketPath) {
    return { socketPath: config.socketPath };
  }
  return process.platform === 'win32'
    ? { socketPath: '//./pipe/docker_engine' }
    : { socketPath: '/var/run/docker.sock' };
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export default dockerModule;
export { dockerModule };
