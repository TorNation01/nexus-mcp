# ADR-0003: Explicit `confirm: true` parameter on destructive tools

- **Status:** Accepted
- **Date:** Phase 2
- **Related:** `AI_RULES.md`, `modules/filesystem/delete_file`,
  `modules/shell/execute`, `modules/proxmox/{start,stop,reboot,shutdown}_vm`,
  `modules/docker/{start,stop,restart}_container`,
  `modules/database/{insert,update,delete}`,
  `modules/supabase/{insert,storage_upload}`,
  `modules/telegram/{set,delete}_webhook`,
  `modules/blockchain/send_transaction`,
  `modules/m2c2/device_control`, `modules/memory/forget`

## Context

Agents call tools autonomously. A halucinated parameter or a misread plan
can quickly turn into a deleted file, a stopped VM, an outbound transaction,
or an irreversible database mutation. There is no human in the loop unless
the protocol forces one.

Bearer-token auth and role-based access control gate *who* can call a tool.
They do nothing about *intent*: an admin client legitimately has access to
`proxmox.stop_vm`, but should not stop the wrong VM because the model
hallucinated a `vmid`.

## Decision

Every tool whose effect is destructive, externally observable, or otherwise
hard to undo requires an explicit `confirm: true` boolean parameter. The
handler must check it first thing and return a structured error otherwise:

```ts
if (params.confirm !== true) {
  return fail('CONFIRM_REQUIRED', 'Set confirm=true to acknowledge this action');
}
```

Categories that require `confirm: true`:

- File system mutations (`delete_file`).
- Shell command execution (`shell.execute` is itself behind a whitelist; the
  whitelist is the gate, but mutating shells should still require confirm).
- VM / container lifecycle (`start_vm`, `stop_vm`, `reboot_vm`,
  `shutdown_vm`, `start_container`, `stop_container`, `restart_container`).
- Database writes (`insert`, `update`, `delete`).
- Webhook configuration (`telegram.set_webhook`, `telegram.delete_webhook`).
- Outbound payments / signed transactions
  (`blockchain.send_transaction`).
- Smart-home control (`m2c2.device_control`).
- Long-lived knowledge mutation (`memory.forget`).
- Supabase writes (`insert`, `storage_upload`).

Read-only tools never require confirm.

## Consequences

**Positive**

- An honest mistake by an agent (omitting the flag) becomes a recoverable
  error, not an irreversible action.
- The flag is visible in the tool's input schema, so MCP clients render it
  to the human operator who is composing the call.
- The pattern is uniform across modules — no module-specific UX to learn.

**Negative**

- A determined or careless agent can still pass `confirm: true`. This is
  defense in depth, not bulletproof. Pair with rate limits and audit logs.
- Each new destructive tool must remember to opt in. The expected mitigation
  is convention plus the per-module test for "no-confirm rejected".
