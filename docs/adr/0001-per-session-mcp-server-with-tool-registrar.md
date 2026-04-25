# ADR-0001: Per-session `McpServer` with a `ToolRegistrar` abstraction

- **Status:** Accepted
- **Date:** Phase 1
- **Related:** `src/tool-registry.ts`, `src/server.ts`, `src/module-loader.ts`

## Context

`ARCHITECTURE.md` §3.1 specifies the module contract as
`register(server: McpServer, config, services)`. The straightforward reading
is: instantiate one `McpServer`, hand it to every module's `register()`,
and let modules call `server.tool(...)` directly.

That works, but it conflicts with two other requirements:

1. **Per-client role-based access control.** Different clients
   (`nathan-claude` admin, `astra-hermes` agent, `astra-sentinel` infra) must
   see *different sets of tools*. The MCP SDK exposes the tool list at
   `tools/list` time per-connection, so the server instance that handles a
   given session must already have only the permitted tools registered.
2. **Rate limiting and structured `{ success, data, error }` responses on
   every handler.** These need to wrap every tool consistently without each
   module having to remember to opt in.

A single shared `McpServer` would expose every tool to every client and
would require each module to manually wrap its handlers.

## Decision

Introduce a `ToolRegistrar` abstraction. Modules still receive an
`McpServer`-shaped object in `register()` (same `.tool(name, schema, handler)`
API), but it is in fact a registrar that *records* tool definitions instead
of binding them to a server.

At connection time:

1. The HTTP server identifies the client from its bearer token.
2. It builds a fresh `McpServer` instance for that session.
3. It calls `bindToolsToServer(server, tools, services, client)` which
   filters by the client's role (via `access-control` middleware) and
   binds each permitted tool — wrapped with rate-limiting and the
   `{ success, data, error }` envelope.
4. The session uses that scoped server for its lifetime.

Modules remain unaware of any of this. The contract still reads as
`register(server, config, services)`.

## Consequences

**Positive**

- Fine-grained per-client tool exposure with no extra effort from module
  authors.
- Centralized rate-limiting and response shaping; modules cannot forget.
- Modules are testable in isolation: they only depend on the registrar's
  `.tool()` shape, not on a live MCP server.
- Adding new clients/roles is pure config — no code change.

**Negative**

- Slight memory overhead: one `McpServer` per active session instead of one
  global. Acceptable for the expected handful of long-lived agent
  connections.
- Module authors who read MCP SDK examples and try to call SDK-only methods
  on `server` (e.g. `server.notification(...)`) will hit a runtime gap. The
  registrar implements only `.tool()` today; extend it as needs arise.
