# Architecture Decision Records (ADRs)

This directory captures the significant architectural decisions made while
building Nexus MCP. Each ADR is a short, immutable record of one decision —
why it was made, what alternatives were considered, and what consequences
followed.

When a later decision supersedes an earlier one, mark the older ADR as
`Superseded by ADR-XXXX` rather than editing its content.

## Format

Each file follows the lightweight Michael Nygard template:

- **Status** — proposed / accepted / superseded / deprecated
- **Context** — the forces in play, the problem being solved
- **Decision** — what was chosen, in active voice
- **Consequences** — the resulting trade-offs, both positive and negative

## Index

| ADR | Title | Status |
|-----|-------|--------|
| [0001](0001-per-session-mcp-server-with-tool-registrar.md) | Per-session `McpServer` with a `ToolRegistrar` abstraction | Accepted |
| [0002](0002-event-bus-for-cross-module-communication.md) | Event bus instead of direct cross-module imports | Accepted |
| [0003](0003-confirm-flag-for-destructive-tools.md) | Explicit `confirm: true` parameter on destructive tools | Accepted |
| [0004](0004-per-call-private-keys-for-blockchain.md) | Blockchain private keys passed per call, never stored | Accepted |
| [0005](0005-lazy-dynamic-imports-for-native-drivers.md) | Lazy dynamic imports for optional native drivers | Accepted |
| [0007](0007-mcp-bridge-and-operator-dashboard.md) | MCP bridge aggregation + operator dashboard | Accepted |

## Adding a new ADR

1. Pick the next four-digit number.
2. Copy an existing ADR as a starting point.
3. Keep it short. One page is the target.
4. Update the index above and link from `CHANGELOG.md` if the decision
   meaningfully changes externally observable behavior.
