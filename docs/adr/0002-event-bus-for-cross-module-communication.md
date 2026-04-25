# ADR-0002: Event bus instead of direct cross-module imports

- **Status:** Accepted
- **Date:** Phase 3
- **Related:** `src/utils/event-bus.ts`, `modules/notifications/`,
  `modules/telegram/`, `AI_RULES.md` rule 10

## Context

`AI_RULES.md` rule 10 prohibits cross-module imports
(`modules/foo` cannot `import` from `modules/bar`). Phase 3 introduces the
first cross-module use case: the `notifications` module should be able to
deliver alerts via Telegram and email without depending on those modules.

A hard import would couple the modules' build, lifecycle, and load order:
`notifications` would fail to load if `telegram` was disabled, and the
modular plug-in story would be broken.

## Decision

All cross-module communication goes through `SharedServices.eventBus`
(an in-process typed `EventEmitter` wrapper). Concretely:

- **`telegram`** *emits* `telegram.message_received` when its poller sees a
  new update.
- **`notifications`** *emits* `notifications.dispatch` from its `send` /
  `broadcast` tools and *subscribes* to `telegram.message_received` for
  optional logging.
- A bridge module (or the user's own integration) can subscribe to
  `notifications.dispatch` and forward to whichever channel module is loaded.

`notifications` imports nothing from `telegram` or `email`. They communicate
only via event names.

## Consequences

**Positive**

- Modules can be enabled, disabled, replaced, or added with no code changes
  to other modules.
- Load order is irrelevant.
- New channel modules (e.g. Slack, Discord, SMS) only need to subscribe to
  `notifications.dispatch` — the dispatcher does not need to know about
  them.
- Tests for one module never need to import another module.

**Negative**

- Event names become a hidden API contract. They must be documented in each
  emitter module's `README.md` and treated as breaking changes when renamed.
- Errors in subscribers are swallowed and only logged. The event bus
  catches and logs handler exceptions so one bad subscriber cannot crash
  the publisher; failure handling is the subscriber's responsibility.
- No request/response semantics. Anything that needs a return value from
  another module should expose an MCP tool instead.
