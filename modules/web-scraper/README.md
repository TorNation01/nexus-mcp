# Module Template

Copy this directory to create a new module:

```bash
cp -r modules/_template modules/<your-module-name>
```

Then:

1. Rename the exported module variable in `index.ts`.
2. Update `name`, `version`, `description`.
3. Replace the example tool(s) under `tools/` with your real tools.
4. Define your config in `config.ts` (Zod schema) and `config.yaml` (values).
5. Add any required secrets to `.env` and reference them with `${VAR_NAME}` syntax.
6. Add the module name to `nexus.config.yaml` under `modules.enabled`.
7. Restart the server.

## Tool checklist

For every tool you add:

- Namespaced name: `<module>.<tool>` (e.g. `telegram.send_message`)
- 2-4 sentence description that tells an AI agent **when to use it**, **what it returns**, and **side effects**
- Every Zod parameter has `.describe()`
- Destructive operations require `confirm: true`
- Returns `ok(data)` on success, `fail(message)` on failure
- Has at least one test in `__tests__/`
