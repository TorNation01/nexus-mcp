# docker

Local Docker engine via [`dockerode`](https://github.com/apocas/dockerode). Connects to the Unix socket on Linux (`/var/run/docker.sock`) by default, or to the named pipe on Windows. Override with `socketPath` or `host`/`port`/`protocol`.

## Tools

Read-only:

- `docker.ping`
- `docker.list_containers` `(all?)`
- `docker.list_images`
- `docker.container_stats` `(id)`
- `docker.container_logs` `(id, tail?)` — output capped at `maxLogsBytes`.

Lifecycle — all require `confirm: true`:

- `docker.start_container`
- `docker.stop_container`
- `docker.restart_container`

## Config

```yaml
socketPath: /var/run/docker.sock   # default on POSIX
defaultLogsTail: 200
maxLogsBytes: 262144
# OR connect via TCP
# host: 192.168.1.50
# port: 2375
# protocol: http
```

## Security

The user running Nexus must be in the `docker` group (or have access to the socket). Lifecycle ops are gated by `confirm: true`. Logs and stats are bounded to avoid flooding clients.
