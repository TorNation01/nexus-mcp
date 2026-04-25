# filesystem

Sandboxed file operations. Every path is validated against the configured `allowedDirs`. Path traversal (`../`) is blocked. Relative paths are rejected.

## Tools

- `filesystem.read_file` — Read text or base64.
- `filesystem.write_file` — Write text or base64. Creates parent dirs.
- `filesystem.list_directory` — List entries with type/size/mtime.
- `filesystem.file_info` — Stat a path.
- `filesystem.delete_file` — Delete a file (requires `confirm: true`).
- `filesystem.search_files` — Substring match on file names recursively.

## Config

```yaml
allowedDirs:
  - /opt/nexus-mcp/logs
  - /var/lib/nexus-shared
maxFileBytes: 10485760  # 10 MiB cap on read
allowDelete: true
allowWrite: true
```

`allowedDirs` MUST be set or every call will fail with `PATH_DENIED`.

## Security

- All paths must be absolute (`isAbsolute` check).
- Paths are normalised then matched against allowed roots; subdirectory access requires the path to start with `<allowed>/`.
- Symlinks resolve as the OS does — if you want hard sandboxing, point `allowedDirs` at a directory with no symlinks pointing out.
