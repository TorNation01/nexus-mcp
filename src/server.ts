import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { dirname, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { AccessControl } from './middleware/access-control.js';
import { AuthService } from './middleware/auth.js';
import { ModuleLoader } from './module-loader.js';
import { bindToolsToServer, type RegisteredTool } from './tool-registry.js';
import type {
  ClientIdentity,
  ModuleRegistryEntry,
  NexusModule,
  SharedServices,
} from './types.js';
import { tryHandleOperatorRequest } from './operator-dashboard.js';
import { ConfigManager } from './utils/config.js';
import { EventBus } from './utils/event-bus.js';
import { HttpClient } from './utils/http-client.js';
import { createLogger, initLogger } from './utils/logger.js';
import { RateLimiter } from './utils/rate-limiter.js';
import { SecretsManager } from './utils/secrets.js';

const ROOT_DIR = resolve(process.cwd());
const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const MODULES_DIR = resolve(SCRIPT_DIR, '..', 'modules');

interface RuntimeState {
  config: ConfigManager;
  secrets: SecretsManager;
  auth: AuthService;
  acl: AccessControl;
  rateLimiter: RateLimiter;
  eventBus: EventBus;
  registry: ModuleRegistryEntry[];
  modules: Map<string, NexusModule>;
  tools: RegisteredTool[];
}

async function bootstrap(): Promise<RuntimeState> {
  const secrets = new SecretsManager(resolve(ROOT_DIR, '.env'));
  const config = new ConfigManager(ROOT_DIR, secrets);
  const cfg = config.get();

  const isStdio = cfg.server.transport === 'stdio';
  const logger = initLogger({
    level: cfg.server.logLevel,
    pretty: !isStdio && process.stdout.isTTY === true,
  });

  logger.info(
    { transport: cfg.server.transport, host: cfg.server.host, port: cfg.server.port },
    'nexus-mcp starting',
  );

  const rateLimiter = new RateLimiter(cfg.rateLimits);
  const eventBus = new EventBus(createLogger('event-bus'));
  const httpClient = new HttpClient(createLogger('http-client'));
  const auth = new AuthService(cfg);
  const acl = new AccessControl(cfg);

  const services: SharedServices = {
    logger: createLogger('module'),
    config,
    secrets,
    rateLimiter,
    eventBus,
    httpClient,
    registry: () => state.registry,
  };

  const loader = new ModuleLoader(MODULES_DIR, createLogger('module-loader'));
  const { registry, modules, tools } = await loader.load(services, cfg);

  const state: RuntimeState = {
    config,
    secrets,
    auth,
    acl,
    rateLimiter,
    eventBus,
    registry,
    modules,
    tools,
  };

  installSignalHandlers(state, logger);
  return state;
}

function installSignalHandlers(state: RuntimeState, logger: ReturnType<typeof createLogger>): void {
  const shutdown = async (signal: string): Promise<void> => {
    logger.info({ signal }, 'shutting down');
    for (const [name, mod] of state.modules.entries()) {
      if (mod.shutdown) {
        try {
          await mod.shutdown();
          logger.info({ module: name }, 'module shutdown complete');
        } catch (error) {
          logger.error({ module: name, error }, 'module shutdown failed');
        }
      }
    }
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGHUP', () => {
    try {
      logger.info('SIGHUP: reloading config and secrets');
      state.config.reload();
      const cfg = state.config.get();
      state.auth.rebuild(cfg);
      state.acl.updateConfig(cfg);
      state.rateLimiter.updateConfig(cfg.rateLimits);
      logger.info('config reload complete');
    } catch (error) {
      logger.error({ error }, 'config reload failed');
    }
  });
}

function createServerForClient(client: ClientIdentity, state: RuntimeState): McpServer {
  const cfg = state.config.get();
  const server = new McpServer(
    {
      name: 'nexus-mcp',
      version: '0.1.0',
    },
    {
      capabilities: {
        tools: {},
        logging: {},
      },
      instructions:
        'Nexus MCP is a modular tool gateway. Tools are namespaced as `module.tool_name`. ' +
        'Call `system.list_tools` first to discover what is available to you. ' +
        'Always check the role of the caller before assuming a tool exists.',
    },
  );

  void cfg;
  bindToolsToServer(server, state.tools, {
    client,
    rateLimiter: state.rateLimiter,
    logger: createLogger('tool-call'),
    permittedModules: (mod) => state.acl.canAccessModule(client, mod),
  });

  return server;
}

async function startStdio(state: RuntimeState): Promise<void> {
  const cfg = state.config.get();
  const stdioClient: ClientIdentity = (() => {
    const adminClient = cfg.clients.find((c) => cfg.roles[c.role]?.modules === '*');
    return adminClient
      ? { id: adminClient.id, role: adminClient.role }
      : { id: 'stdio-local', role: 'admin' };
  })();

  if (!cfg.roles.admin) {
    cfg.roles.admin = { modules: '*' };
  }

  const server = createServerForClient(stdioClient, state);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

async function startHttp(state: RuntimeState): Promise<void> {
  const cfg = state.config.get();
  const log = createLogger('http');
  const sseTransports = new Map<string, SSEServerTransport>();
  const streamableTransports = new Map<string, StreamableHTTPServerTransport>();

  const httpServer = createServer((req, res) => {
    void handleRequest(req, res, state, sseTransports, streamableTransports, log);
  });

  await new Promise<void>((res) => {
    httpServer.listen(cfg.server.port, cfg.server.host, () => res());
  });

  log.info(
    { host: cfg.server.host, port: cfg.server.port },
    'nexus-mcp listening (StreamableHTTP /mcp, SSE /sse, health /health, operator /dashboard)',
  );
}

async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  state: RuntimeState,
  sseTransports: Map<string, SSEServerTransport>,
  streamableTransports: Map<string, StreamableHTTPServerTransport>,
  log: ReturnType<typeof createLogger>,
): Promise<void> {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  const path = url.pathname;

  if (req.method === 'GET' && path === '/health') {
    return respondHealth(res, state);
  }

  if (req.method === 'GET' && path === '/') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        name: 'nexus-mcp',
        version: '0.1.0',
        endpoints: ['/mcp', '/sse', '/health', '/dashboard', '/api/nexus/summary'],
      }),
    );
    return;
  }

  const dashHandled = await tryHandleOperatorRequest(req, res, state, (r) => authenticateRequest(r, state));
  if (dashHandled) return;

  if (path === '/mcp') {
    return handleStreamableHttp(req, res, state, streamableTransports, log);
  }

  if (path === '/sse' || path === '/messages') {
    return handleSse(req, res, state, sseTransports, log);
  }

  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: 'not found', path }));
}

function authenticateRequest(req: IncomingMessage, state: RuntimeState): ClientIdentity | null {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  const headerToken = req.headers.authorization;
  const queryToken = url.searchParams.get('token') ?? undefined;
  return state.auth.authenticate(headerToken) ?? state.auth.authenticateToken(queryToken);
}

function unauthorized(res: ServerResponse): void {
  res.writeHead(401, {
    'content-type': 'application/json',
    'www-authenticate': 'Bearer realm="nexus-mcp"',
  });
  res.end(JSON.stringify({ error: 'unauthorized' }));
}

async function handleStreamableHttp(
  req: IncomingMessage,
  res: ServerResponse,
  state: RuntimeState,
  transports: Map<string, StreamableHTTPServerTransport>,
  log: ReturnType<typeof createLogger>,
): Promise<void> {
  const sessionIdHeader = req.headers['mcp-session-id'];
  const sessionId = Array.isArray(sessionIdHeader) ? sessionIdHeader[0] : sessionIdHeader;

  let transport = sessionId ? transports.get(sessionId) : undefined;

  if (!transport) {
    const client = authenticateRequest(req, state);
    if (!client) return unauthorized(res);

    transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id: string) => {
        transports.set(id, transport!);
        log.info({ sessionId: id, client: client.id }, 'streamable http session opened');
      },
    });

    transport.onclose = () => {
      if (transport?.sessionId) transports.delete(transport.sessionId);
      log.info({ sessionId: transport?.sessionId, client: client.id }, 'streamable http session closed');
    };

    const server = createServerForClient(client, state);
    await server.connect(transport);
  }

  let body: unknown = undefined;
  if (req.method === 'POST') {
    body = await readJson(req);
  }
  await transport.handleRequest(req, res, body);
}

async function handleSse(
  req: IncomingMessage,
  res: ServerResponse,
  state: RuntimeState,
  transports: Map<string, SSEServerTransport>,
  log: ReturnType<typeof createLogger>,
): Promise<void> {
  if (req.method === 'GET') {
    const client = authenticateRequest(req, state);
    if (!client) return unauthorized(res);

    const transport = new SSEServerTransport('/messages', res);
    transports.set(transport.sessionId, transport);
    transport.onclose = () => {
      transports.delete(transport.sessionId);
      log.info({ sessionId: transport.sessionId, client: client.id }, 'sse session closed');
    };

    const server = createServerForClient(client, state);
    await server.connect(transport);
    log.info({ sessionId: transport.sessionId, client: client.id }, 'sse session opened');
    return;
  }

  if (req.method === 'POST') {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    const sessionId = url.searchParams.get('sessionId');
    if (!sessionId) {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'missing sessionId' }));
      return;
    }
    const transport = transports.get(sessionId);
    if (!transport) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'session not found' }));
      return;
    }
    await transport.handlePostMessage(req, res);
    return;
  }

  res.writeHead(405, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: 'method not allowed' }));
}

async function respondHealth(res: ServerResponse, state: RuntimeState): Promise<void> {
  const moduleHealth: Array<{ name: string; status: string; healthy?: boolean; details?: string }> = [];
  for (const entry of state.registry) {
    const mod = state.modules.get(entry.name);
    if (mod?.healthCheck) {
      try {
        const hc = await mod.healthCheck();
        moduleHealth.push({
          name: entry.name,
          status: entry.status,
          healthy: hc.healthy,
          details: hc.details,
        });
      } catch (error) {
        moduleHealth.push({
          name: entry.name,
          status: entry.status,
          healthy: false,
          details: error instanceof Error ? error.message : String(error),
        });
      }
    } else {
      moduleHealth.push({ name: entry.name, status: entry.status });
    }
  }

  const overall = moduleHealth.every((m) => m.status !== 'error' && m.healthy !== false);
  res.writeHead(overall ? 200 : 503, { 'content-type': 'application/json' });
  res.end(
    JSON.stringify({
      ok: overall,
      uptimeSec: Math.round(process.uptime()),
      modules: moduleHealth,
    }),
  );
}

function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((res, rej) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      if (chunks.length === 0) return res(undefined);
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        if (text.length === 0) return res(undefined);
        res(JSON.parse(text));
      } catch (error) {
        rej(error);
      }
    });
    req.on('error', rej);
  });
}

async function main(): Promise<void> {
  const state = await bootstrap();
  const cfg = state.config.get();

  if (cfg.server.transport === 'stdio') {
    await startStdio(state);
  } else {
    await startHttp(state);
  }
}

main().catch((error: unknown) => {
  console.error('fatal:', error);
  process.exit(1);
});
