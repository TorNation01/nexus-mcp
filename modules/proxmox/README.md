# proxmox

Manage a Proxmox VE cluster via the REST API. Auth is **API token only** — no passwords in config.

## Tools

Read-only:

- `proxmox.list_nodes`
- `proxmox.cluster_status`
- `proxmox.list_vms` `(node?)`
- `proxmox.list_containers` `(node?)`
- `proxmox.vm_status` `(vmid, node?, type?)`
- `proxmox.task_status` `(upid, node?)`

Destructive — all require `confirm: true`:

- `proxmox.start_vm`
- `proxmox.stop_vm`
- `proxmox.reboot_vm`
- `proxmox.shutdown_vm`

`type` defaults to `qemu`; pass `lxc` for containers.

## Config

```yaml
baseUrl: https://proxmox.lan:8006
tokenId: root@pam!nexus
tokenSecret: ${PROXMOX_TOKEN_SECRET}
defaultNode: pve
```

Generate the token in the Proxmox UI: **Datacenter → Permissions → API Tokens → Add**. Grant the token only the privileges its role needs (e.g. `PVEVMAdmin` on `/`).

## Security

- Pass the secret only via `${PROXMOX_TOKEN_SECRET}` from `.env`; never hardcode it.
- Stop/reboot/shutdown require `confirm: true`. The handler refuses without it.
- All API calls run with a 15s timeout (configurable). The HTTP client retries idempotent GETs.
