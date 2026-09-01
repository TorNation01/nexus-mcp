/**
 * MCP bridge: connects to other MCP servers as a client and re-exposes their tools
 * under namespaced modules `mcp-{id}` so Nexus RBAC and rate limits apply per bridge.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Logger } from 'pino';
import type { ZodRawShape } from 'zod';
import { z } from 'zod';

import type { NexusModule } from '../../src/types.js';
import { fail, ok } from '../../src/types.js';

const StdioServer = z.object({
  id: z.string().min(1).describe('Stable id; becomes RBAC module name prefix mcp-{id}'),
  enabled: z.boolean().optional().default(true),
  transport: z.literal('stdio'),
  command: z.string().min(1),
  args: z.array(z.string()).optional(),
  cwd: z.string().optional(),
  env: z.record(z.string()).optional(),
});

const HttpLikeServer = z.object({
  id: z.string().min(1),
  enabled: z.boolean().optional().default(true),
  transport: z.enum(['streamableHttp', 'sse']),
  url: z.string().url().describe('Full MCP URL, e.g. https://host/mcp or https://host/sse'),
  bearerToken: z.string().optional().describe('Authorization Bearer token for the child server'),
});

const ConfigSchema = z.object({
  enabled: z.boolean().optional().default(true),
  servers: z.array(z.union([StdioServer, HttpLikeServer])).default([]),
});

type Config = z.infer<typeof ConfigSchema>;
type BridgeServer = Config['servers'][number];

export function slugServerId(id: string): string {
  const s = id
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return s.length > 0 ? s : 'server';
}

export function safeChildToolName(name: string): string {
  return name.replace(/[^a-zA-Z0-9_.-]/g, '_');
}

interface HeldConnection {
  serverId: string;
  client: Client;
  close: () => Promise<void>;
}

/**
 * Input shape for proxied tools.
 * Nexus registers tools through Zod shapes, so unknown top-level keys are stripped by the registry.
 * Put upstream MCP arguments under `arguments`; the handler unwraps them before forwarding.
 */
const BRIDGE_INPUT_SHAPE = {
  arguments: z.record(z.unknown()).optional().describe('Arguments to pass through to the upstream MCP tool.'),
} satisfies ZodRawShape;

let activeBridgeConnections: HeldConnection[] = [];

function serializeCallToolResult(result: Awaited<ReturnType<Client['callTool']>>): unknown {
  if (result && typeof result === 'object' && 'content' in result) {
    return {
      content: result.content,
      isError: result.isError,
      structuredContent: result.structuredContent,
    };
  }
  return result;
}

async function listAllTools(client: Client): Promise<Array<{ name: string; description?: string }>> {
  const out: Array<{ name: string; description?: string }> = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await client.listTools(cursor ? { cursor } : {});
    for (const t of page.tools) {
      out.push({ name: t.name, description: t.description });
    }
    if (!page.nextCursor) break;
    cursor = page.nextCursor;
  }
  return out;
}

async function connectOne(server: BridgeServer, log: Logger): Promise<HeldConnection | null> {
  const client = new Client({ name: 'nexus-mcp-bridge', version: '1.0.0' }, { capabilities: {} });

  try {
    if (server.transport === 'stdio') {
      await client.connect(
        new StdioClientTransport({
          command: server.command,
          args: server.args ?? [],
          cwd: server.cwd,
          env: server.env,
          stderr: 'ignore',
        }),
      );
    } else if (server.transport === 'streamableHttp') {
      const headers: Record<string, string> = {};
      if (server.bearerToken) headers.Authorization = `Bearer ${server.bearerToken}`;
      await client.connect(
        new StreamableHTTPClientTransport(new URL(server.url), {
          requestInit: Object.keys(headers).length ? { headers } : undefined,
        }),
      );
    } else {
      const headers: Record<string, string> = {};
      if (server.bearerToken) headers.Authorization = `Bearer ${server.bearerToken}`;
      await client.connect(
        new SSEClientTransport(new URL(server.url), {
          requestInit: Object.keys(headers).length ? { headers } : undefined,
        }),
      );
    }

    log.info({ serverId: server.id, transport: server.transport }, 'mcp-bridge connected');
    return {
      serverId: server.id,
      client,
      close: async () => {
        try {
          await client.close();
        } catch {
          /* ignore */
        }
      },
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log.error({ serverId: server.id, error: message }, 'mcp-bridge connect failed');
    try {
      await client.close();
    } catch {
      /* ignore */
    }
    return null;
  }
}

const mcpBridgeModule: NexusModule<Config> = {
  name: 'mcp-bridge',
  version: '1.0.0',
  description:
    'Aggregates tools from other MCP servers (stdio, Streamable HTTP, or legacy SSE). Each server becomes RBAC module `mcp-{id}`. Security: only add MCPs you trust — proxied tools run with Nexus process privileges.',
  configSchema: ConfigSchema,

  async register(server, config, services) {
    const log = services.logger.child({ module: 'mcp-bridge' });
    activeBridgeConnections = [];

    if (!config.enabled) {
      log.info('mcp-bridge disabled in config');
      return;
    }

    const held: HeldConnection[] = [];

    for (const srv of config.servers) {
      if (!srv.enabled) continue;
      const slug = slugServerId(srv.id);
      const moduleKey = `mcp-${slug}`;

      const conn = await connectOne(srv, log);
      if (!conn) continue;
      held.push(conn);

      let tools: Array<{ name: string; description?: string }>;
      try {
        tools = await listAllTools(conn.client);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        log.error({ serverId: srv.id, error: message }, 'mcp-bridge listTools failed');
        await conn.close();
        held.pop();
        continue;
      }

      const usedNames = new Set<string>();
      for (const t of tools) {
        const seg = safeChildToolName(t.name);
        let fullName = `${moduleKey}.${seg}`;
        if (usedNames.has(fullName)) {
          let n = 2;
          while (usedNames.has(`${moduleKey}.${seg}_${n}`)) n++;
          fullName = `${moduleKey}.${seg}_${n}`;
        }
        usedNames.add(fullName);

        const desc =
          (t.description ?? 'Proxied MCP tool.') +
          `\n\n_External MCP server \`${srv.id}\` (\`${srv.transport}\`). Original tool name: \`${t.name}\`._`;

        server.tool(
          fullName,
          desc,
          BRIDGE_INPUT_SHAPE,
          async (input) => {
            try {
              const passthroughArgs =
                input && typeof input === 'object' && 'arguments' in input
                  ? ((input as { arguments?: Record<string, unknown> }).arguments ?? {})
                  : (input as Record<string, unknown>);
              const result = await conn.client.callTool({
                name: t.name,
                arguments: passthroughArgs,
              });
              return ok(serializeCallToolResult(result));
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error);
              return fail(message, 'BRIDGE_CALL_FAILED');
            }
          },
          { module: moduleKey },
        );
      }

      log.info({ serverId: srv.id, module: moduleKey, toolCount: tools.length }, 'mcp-bridge tools registered');
    }

    activeBridgeConnections = held;

    server.tool(
      'mcp-bridge.list_connections',
      'Lists upstream MCP servers this bridge holds open after startup. Does not expose secrets.',
      {},
      async () => {
        return ok({
          connections: activeBridgeConnections.map((h) => ({
            serverId: h.serverId,
            active: true,
          })),
        });
      },
    );
  },

  async healthCheck() {
    if (activeBridgeConnections.length === 0) {
      return { healthy: true, details: 'no upstream MCP connections' };
    }
    let okCount = 0;
    for (const h of activeBridgeConnections) {
      try {
        await h.client.ping();
        okCount++;
      } catch {
        /* ignore */
      }
    }
    const healthy = okCount === activeBridgeConnections.length;
    return {
      healthy,
      details: `${okCount}/${activeBridgeConnections.length} upstream MCPs responded to ping`,
    };
  },

  async shutdown() {
    for (const h of activeBridgeConnections) {
      await h.close();
    }
    activeBridgeConnections = [];
  },
};

export default mcpBridgeModule;
export { mcpBridgeModule };
