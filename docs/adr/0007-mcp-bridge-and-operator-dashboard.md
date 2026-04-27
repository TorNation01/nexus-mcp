# ADR-0007: MCP bridge aggregation and operator dashboard

- **Status:** Accepted
- **Date:** 2026-04-27
- **Related:** `modules/mcp-bridge/`, `src/operator-dashboard.ts`, `src/operator-dashboard.html`

## Context

Nexus ships many first-party modules, but the ecosystem also includes hundreds of
small MCP servers (vendor CLIs wrapped in stdio, remote HTTP gateways, etc.).
Operators asked to:

1. **Compose** those MCPs behind a single Nexus endpoint so Cursor and other
   clients only configure one server.
2. **Observe** tools, clients, and bridge wiring without reading YAML on disk.
3. **Request** new tools through a lightweight queue instead of ad-hoc chat.

## Decision

### MCP bridge (`mcp-bridge` module)

- At **startup**, for each configured upstream in `modules/mcp-bridge/config.yaml`,
  Nexus acts as an **MCP client** (`@modelcontextprotocol/sdk` `Client` + stdio,
  Streamable HTTP, or legacy SSE transport).
- Each upstream tool is re-registered on Nexus with name `mcp-{slug}.{sanitizedOriginal}`
  and RBAC module `mcp-{slug}` so existing `bindToolsToServer` + rate limiting apply.
- `ToolRegistrar` gained an optional per-tool **`module` override** so one filesystem
  module can emit tools under many logical module keys.
- `AccessControl` gained **prefix wildcards** in role module lists (e.g. `mcp-*`)
  so operators do not have to enumerate every dynamic bridge id.

### Operator dashboard

- Served as static HTML at **`GET /dashboard`** (no SPA build pipeline).
- JSON APIs under **`/api/nexus/*`**, authenticated with the **same bearer tokens**
  as MCP HTTP sessions.
- **`GET /api/nexus/summary`** returns tools (with role matrix), clients (no tokens),
  module registry snapshot, and sanitized mcp-bridge config rows.
- **`POST /api/nexus/feature-request`** appends JSON lines to
  `data/feature-requests.jsonl` — **admin role only**.

`src/operator-dashboard.html` is copied next to compiled `server.js` via
`scripts/copy-static.mjs` in `npm run build` so production deployments still find
the asset.

## Consequences

**Positive**

- One URL + one token model for heterogeneous MCP backends.
- Operators get immediate visibility into effective RBAC without spelunking logs.
- Feature requests are durable on disk for triage.

**Negative**

- Bridge connections are **not** hot-reloaded on `SIGHUP` today — config changes
  require restart.
- Passthrough Zod schemas for bridged tools are looser than hand-authored modules;
  upstream servers must validate arguments.
- Dashboard HTML is public; only APIs are token-gated — acceptable for an internal
  operator surface; do not expose `/dashboard` on the public internet without network
  ACLs or Zero Trust in front.
