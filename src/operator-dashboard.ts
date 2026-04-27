import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { parse as parseYaml } from 'yaml';

import type { RegisteredTool } from './tool-registry.js';
import type { ModuleRegistryEntry, NexusConfig } from './types.js';
import type { ConfigManager } from './utils/config.js';
import type { SecretsManager } from './utils/secrets.js';

/** Minimal server snapshot for the operator dashboard (avoids circular imports with server.ts). */
export interface DashboardSnapshot {
  config: ConfigManager;
  secrets: SecretsManager;
  registry: ModuleRegistryEntry[];
  tools: RegisteredTool[];
}

function dashboardHtmlPath(): string {
  return join(dirname(fileURLToPath(import.meta.url)), 'operator-dashboard.html');
}

/** Read from disk each time so dev edits to operator-dashboard.html apply without a separate cache bust. */
export function getOperatorDashboardHtml(): string {
  return readFileSync(dashboardHtmlPath(), 'utf8');
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      try {
        const t = Buffer.concat(chunks).toString('utf8');
        if (!t.trim()) return resolve({});
        resolve(JSON.parse(t) as unknown);
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

function isAdminRole(cfg: NexusConfig, role: string): boolean {
  const r = cfg.roles[role];
  return r?.modules === '*';
}

function modulesDisplayForRole(cfg: NexusConfig, role: string): string {
  const r = cfg.roles[role];
  if (!r) return '(unknown role)';
  if (r.modules === '*') return 'All (*)';
  return r.modules.join(', ');
}

function roleCanAccessModule(cfg: NexusConfig, roleName: string, moduleName: string): boolean {
  const r = cfg.roles[roleName];
  if (!r) return false;
  if (r.modules === '*') return true;
  for (const entry of r.modules) {
    if (entry === moduleName) return true;
    if (entry.endsWith('*') && entry.length > 1 && moduleName.startsWith(entry.slice(0, -1))) return true;
  }
  return false;
}

function rolesForToolModule(cfg: NexusConfig, moduleName: string): string[] {
  const names: string[] = [];
  for (const roleName of Object.keys(cfg.roles)) {
    if (roleCanAccessModule(cfg, roleName, moduleName)) names.push(roleName);
  }
  return names;
}

function loadBridgeSummary(rootDir: string, resolveSecrets: (raw: string) => string): unknown[] {
  const yamlPath = join(rootDir, 'modules', 'mcp-bridge', 'config.yaml');
  if (!existsSync(yamlPath)) return [];
  try {
    const raw = readFileSync(yamlPath, 'utf8');
    const resolved = resolveSecrets(raw);
    const doc = parseYaml(resolved) as { servers?: Array<Record<string, unknown>> };
    const servers = doc.servers ?? [];
    return servers.map((s) => ({
      id: String(s.id ?? ''),
      transport: String(s.transport ?? ''),
      url: typeof s.url === 'string' ? s.url : undefined,
      command: typeof s.command === 'string' ? s.command : undefined,
      args: Array.isArray(s.args) ? s.args.map(String) : undefined,
      enabled: s.enabled !== false,
    }));
  } catch {
    return [];
  }
}

function featureRequestPath(rootDir: string): string {
  return join(rootDir, 'data', 'feature-requests.jsonl');
}

export async function tryHandleOperatorRequest(
  req: IncomingMessage,
  res: ServerResponse,
  state: DashboardSnapshot,
  authenticate: (req: IncomingMessage) => { id: string; role: string } | null,
): Promise<boolean> {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  const path = url.pathname;

  if (req.method === 'GET' && (path === '/dashboard' || path === '/dashboard/')) {
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
    });
    res.end(getOperatorDashboardHtml());
    return true;
  }

  if (!path.startsWith('/api/nexus/')) return false;

  const client = authenticate(req);
  if (!client) {
    res.writeHead(401, { 'content-type': 'application/json', 'www-authenticate': 'Bearer realm="nexus-mcp"' });
    res.end(JSON.stringify({ error: 'unauthorized' }));
    return true;
  }

  const cfg = state.config.get();
  const rootDir = state.config.rootPath();

  if (req.method === 'GET' && path === '/api/nexus/summary') {
    const tools = state.tools.map((t: RegisteredTool) => ({
      name: t.name,
      module: t.module,
      description: t.description,
      roles: rolesForToolModule(cfg, t.module),
    }));

    const clients = cfg.clients.map((c) => ({
      id: c.id,
      role: c.role,
      modulesDisplay: modulesDisplayForRole(cfg, c.role),
    }));

    const modules = state.registry.map((m) => ({
      name: m.name,
      version: m.version,
      description: m.description,
      status: m.status,
      toolCount: m.tools.length,
      error: m.error,
      loadedAt: m.loadedAt instanceof Date ? m.loadedAt.toISOString() : String(m.loadedAt),
    }));

    const bridges = loadBridgeSummary(rootDir, (raw) => state.secrets.resolveString(raw));

    json(res, 200, {
      tools,
      clients,
      roles: cfg.roles,
      modules,
      bridges,
    });
    return true;
  }

  if (req.method === 'POST' && path === '/api/nexus/feature-request') {
    if (!isAdminRole(cfg, client.role)) {
      json(res, 403, { error: 'admin role required' });
      return true;
    }
    try {
      const body = (await readJsonBody(req)) as { title?: string; detail?: string };
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      const detail = typeof body.detail === 'string' ? body.detail.trim() : '';
      if (!title || !detail) {
        json(res, 400, { error: 'title and detail are required' });
        return true;
      }
      const dir = join(rootDir, 'data');
      mkdirSync(dir, { recursive: true });
      const line = JSON.stringify({
        at: new Date().toISOString(),
        client: client.id,
        title,
        detail,
      });
      appendFileSync(featureRequestPath(rootDir), line + '\n', 'utf8');
      json(res, 200, { ok: true });
    } catch {
      json(res, 400, { error: 'invalid json body' });
    }
    return true;
  }

  json(res, 404, { error: 'unknown api route', path });
  return true;
}
