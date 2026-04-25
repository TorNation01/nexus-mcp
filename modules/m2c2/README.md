# m2c2

Smart-home access via the M2C2 home-automation API.

## Tools

- `m2c2.device_list`
- `m2c2.device_status` `(deviceId)`
- `m2c2.device_control` `(deviceId, command, value?, confirm)`
- `m2c2.sensor_data` `(deviceId?)`
- `m2c2.camera_snapshot` `(cameraId)`

## Config

```yaml
baseUrl: https://m2c2.lan
apiToken: ${M2C2_API_TOKEN}
timeoutMs: 10000
```

## Notes

- `device_control` is a generic command POST — it expects the underlying M2C2 API to expose `/api/devices/:id/command` with `{ command, value }`. Adjust the module if your endpoint shape differs.
- All write operations require `confirm: true`.
