# ADR-0005: Lazy dynamic imports for optional native drivers

- **Status:** Accepted
- **Date:** Phase 5
- **Related:** `modules/database/`, `modules/memory/`

## Context

Two Phase-5/6 modules depend on native packages:

- `pg` for Postgres in `database`.
- `better-sqlite3` for SQLite in `database` and `memory`.

`better-sqlite3` requires a C++ build at install time. On a fresh Windows
host without build tools, `npm install` either fails or silently produces
a broken binary. `pg` is pure JS but still imports a non-trivial dependency
graph.

Many Nexus deployments will not use both backends. A small LXC running only
the system + filesystem + telegram modules should not pay the cost of
loading these drivers.

## Decision

Both drivers are imported via dynamic `import()` *inside the function that
first uses them*, not at module top-level:

```ts
const { default: BetterSqlite3 } = await import('better-sqlite3');
```

The `database` module looks at each connection's `driver` field at first
use and only imports that driver. The `memory` module imports
`better-sqlite3` lazily on first DB access (and caches a single promise so
subsequent calls reuse the same instance).

The packages remain in `dependencies` (not `optionalDependencies`) so
`npm ci` produces a deterministic install when build tools are present.
On hosts without build tools, the install can be done with
`npm install --ignore-scripts` for the affected packages, or those
modules can be omitted from `nexus.config.yaml`'s `modules.enabled` list
to avoid loading them.

## Consequences

**Positive**

- Disabled modules incur zero runtime cost.
- Server startup is not blocked on native module load.
- Tests for unrelated modules don't pull in `better-sqlite3` and don't
  fail on hosts without compiled binaries.

**Negative**

- A missing native binary fails *at first tool call*, not at startup. The
  error is surfaced through the standard `{ success: false, error }`
  envelope, but it is later than ideal.
- Dynamic imports defeat tree-shaking and bundle analyzers. Acceptable: we
  ship as Node ESM, not as a bundle.
- Authors of new modules with native deps must remember to follow the
  same pattern. Convention, not enforcement.
