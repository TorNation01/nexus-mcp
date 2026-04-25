# Nexus MCP

Modular, self-hosted Model Context Protocol server. One endpoint, many modules. Add a module once and every connected agent gets the new tools instantly.

## Quick start (local dev on Windows)

```powershell
cd x:\nexus-mcp
npm install
copy .env.example .env
# edit .env: set NATHAN_TOKEN to a strong random string (at minimum)
npm run dev
```

Verify the server is up:

```powershell
curl http://localhost:3100/health
```

You should see a JSON response listing the loaded modules (the `system` module at minimum).

## Connecting a client

Two transports are exposed on the HTTP server:

| Endpoint | Transport | Use case |
|----------|-----------|----------|
| `POST /mcp` | StreamableHTTP (preferred) | Modern MCP clients (Claude Code, Cursor, MCP Inspector) |
| `GET /sse` + `POST /messages` | SSE (legacy) | Older MCP clients (claude.ai web) |
| stdio | stdio | Local CLI subprocess (set `NEXUS_TRANSPORT=stdio`) |

Authenticate with `Authorization: Bearer <token>` (HTTP) or `?token=<token>` (SSE GET).

## Adding a new module

```powershell
xcopy /E /I modules\_template modules\my-service
# edit modules\my-service\index.ts: rename, add tools
# add any required vars to .env
# add "my-service" to nexus.config.yaml under modules.enabled
npm run dev
```

Every connected client now has access to the new tools.

## Project layout

```
src/                 Core layer (do not modify without instruction)
modules/             Plugin modules (where you add capability)
nexus.config.yaml    Server config: clients, roles, rate limits
.env                 Secrets (gitignored)
```

See `ARCHITECTURE.md`, `PRD.md`, `AI_RULES.md`, and `PLAN.md` for the full design.

Significant design decisions made during the build are captured as ADRs in
[`docs/adr/`](docs/adr/README.md).

## Scripts

| Command | What it does |
|---------|--------------|
| `npm run dev` | Run with `tsx watch` for live reload |
| `npm run dev:stdio` | Run on stdio transport (for local MCP clients) |
| `npm run build` | Type-check and emit JS to `dist/` |
| `npm run start` | Run the compiled server |
| `npm test` | Run the test suite |
| `npm run lint:types` | Type-check without emitting |
