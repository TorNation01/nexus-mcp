# shell

Execute pre-approved shell commands. **Whitelist-only** — every command and every argument is validated against the config.

## Tools

- `shell.list_commands` — Show what's allowed.
- `shell.execute` — Run a command with args.

## How the whitelist works

```yaml
allowedCommands:
  - command: ls
    allowedArgs: ["-l", "-la", "-a", "-h"]
    allowAnyTrailing: true
    timeoutMs: 5000
```

- `command` — exact executable name. Looked up via PATH. Never invoked through a shell (no `bash -c`), so `;`, `|`, `>` etc. are inert.
- `allowedArgs` — literal values that may appear as arguments.
- `allowAnyTrailing: true` — after at least one whitelisted arg has matched, additional positional args are accepted (used for paths). Shell metacharacters in trailing args are still rejected.
- `timeoutMs` — per-command timeout. Process is `SIGTERM`'d, then `SIGKILL`'d 2s later.

## Defaults that ship

`ls`, `cat`, `pwd`, `whoami`, `uptime`, `df`, `free`, `systemctl status/is-active/is-enabled`, `journalctl` (read-only), plus common dev helpers: **`git`** (status/diff/log/branch, etc.), **`npm`** (run/ci/install/test/ls/outdated — no unrestricted `exec`), **`node`** (`--version` / `-e`), **`rg`**, **`curl`** (GET-style probes with bounded flags).

Override `modules/shell/config.yaml` to add commands. Be deliberate — every entry is an attack surface.

## What this module does NOT do

- Does not invoke a shell. `shell: false` is set on `spawn`.
- Does not interpolate user input. Args are passed as a literal array.
- Does not allow `sudo`, `rm`, `mv`, `chmod`, write-mode systemctl, etc. (unless you add them).
