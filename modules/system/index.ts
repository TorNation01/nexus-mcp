import { z } from 'zod';

import type { NexusModule } from '../../src/types.js';
import { ok, fail } from '../../src/types.js';

const ConfigSchema = z.object({
  enabled: z.boolean().optional().default(true),
});

type Config = z.infer<typeof ConfigSchema>;

const startedAt = Date.now();

const systemModule: NexusModule<Config> = {
  name: 'system',
  version: '1.0.0',
  description: 'Server health, module listing, uptime, and version info. Always enabled.',
  configSchema: ConfigSchema,

  register(server, _config, services) {
    server.tool(
      'system.ping',
      'Lightweight liveness check. Returns `{ pong: true, timestamp }`. Use this to verify the Nexus server is reachable and the calling token is valid.',
      {},
      async () => ok({ pong: true, timestamp: new Date().toISOString() }),
    );

    server.tool(
      'system.health',
      'Returns the server uptime, memory usage, Node version, and per-module health status. Use this when you need to diagnose whether the server or any module is unhealthy.',
      {},
      async () => {
        try {
          const mem = process.memoryUsage();
          const uptimeSec = Math.round((Date.now() - startedAt) / 1000);
          const registry = services.registry();
          return ok({
            ok: registry.every((m) => m.status !== 'error'),
            uptimeSec,
            nodeVersion: process.version,
            platform: process.platform,
            memory: {
              rssMb: round(mem.rss / 1024 / 1024),
              heapUsedMb: round(mem.heapUsed / 1024 / 1024),
              heapTotalMb: round(mem.heapTotal / 1024 / 1024),
            },
            modules: registry.map((m) => ({
              name: m.name,
              version: m.version,
              status: m.status,
              toolCount: m.tools.length,
              error: m.error,
            })),
          });
        } catch (error) {
          return fail(error instanceof Error ? error.message : String(error));
        }
      },
    );

    server.tool(
      'system.list_modules',
      'Returns the list of loaded modules with their version, status (active/disabled/error), tool count, and load time. Use this to discover what modules are available before deciding which tools to call.',
      {
        includeDisabled: z
          .boolean()
          .optional()
          .default(false)
          .describe('If true, include modules that are loaded but disabled.'),
      },
      async (input) => {
        try {
          const include = (input as { includeDisabled?: boolean }).includeDisabled ?? false;
          const registry = services.registry();
          const filtered = include ? registry : registry.filter((m) => m.status !== 'disabled');
          return ok({
            count: filtered.length,
            modules: filtered.map((m) => ({
              name: m.name,
              version: m.version,
              description: m.description,
              status: m.status,
              tools: m.tools,
              loadedAt: m.loadedAt.toISOString(),
              error: m.error,
            })),
          });
        } catch (error) {
          return fail(error instanceof Error ? error.message : String(error));
        }
      },
    );

    server.tool(
      'system.list_tools',
      'Returns a flat list of all tools exposed by all active modules. Each entry has `name`, `module`, and `description`. Use this when you need to find a tool by capability.',
      {
        moduleFilter: z
          .string()
          .optional()
          .describe('Optional module name to filter by (e.g. "telegram").'),
      },
      async (input) => {
        try {
          const filter = (input as { moduleFilter?: string }).moduleFilter;
          const registry = services.registry().filter((m) => m.status === 'active');
          const tools = registry
            .filter((m) => !filter || m.name === filter)
            .flatMap((m) =>
              m.tools.map((t) => ({
                name: t,
                module: m.name,
              })),
            );
          return ok({ count: tools.length, tools });
        } catch (error) {
          return fail(error instanceof Error ? error.message : String(error));
        }
      },
    );

    server.tool(
      'system.version',
      'Returns the Nexus server version and the version of every loaded module.',
      {},
      async () => {
        const registry = services.registry();
        return ok({
          server: { name: 'nexus-mcp', version: '0.1.0' },
          modules: registry.map((m) => ({ name: m.name, version: m.version, status: m.status })),
        });
      },
    );
  },

  async healthCheck() {
    return { healthy: true };
  },
};

function round(n: number): number {
  return Math.round(n * 100) / 100;
}

export default systemModule;
export { systemModule };
