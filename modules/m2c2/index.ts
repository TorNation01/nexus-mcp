import { z } from 'zod';

import type { NexusModule } from '../../src/types.js';
import { ok, fail } from '../../src/types.js';

const ConfigSchema = z.object({
  enabled: z.boolean().optional().default(true),
  baseUrl: z.string().url().describe('Root of the M2C2 smart-home API.'),
  apiToken: z.string().describe('Bearer token. Use ${M2C2_API_TOKEN}.'),
  timeoutMs: z.number().int().positive().default(10_000),
});

type Config = z.infer<typeof ConfigSchema>;

const m2c2Module: NexusModule<Config> = {
  name: 'm2c2',
  version: '1.0.0',
  description:
    'Smart-home access via the M2C2 API (devices, sensors, cameras). Read-heavy; device control requires confirm=true.',
  configSchema: ConfigSchema,

  register(server, config, services) {
    const log = services.logger.child({ module: 'm2c2' });
    const baseUrl = config.baseUrl.replace(/\/$/, '');
    const headers = { Authorization: `Bearer ${config.apiToken}` };

    const get = async <T>(path: string): Promise<T> => {
      const r = await services.httpClient.request<T>(`${baseUrl}${path}`, {
        method: 'GET',
        headers,
        timeoutMs: config.timeoutMs,
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.data;
    };

    const post = async <T>(path: string, body: Record<string, unknown>): Promise<T> => {
      const r = await services.httpClient.request<T>(`${baseUrl}${path}`, {
        method: 'POST',
        headers,
        body,
        timeoutMs: config.timeoutMs,
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.data;
    };

    server.tool(
      'm2c2.device_list',
      'List all known devices.',
      {},
      async () => {
        try {
          const devices = await get<unknown[]>('/api/devices');
          return ok({ count: Array.isArray(devices) ? devices.length : 0, devices });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'm2c2.device_status',
      'Get the live status of a device by id.',
      { deviceId: z.string() },
      async (input) => {
        try {
          const params = input as { deviceId: string };
          const device = await get<Record<string, unknown>>(
            `/api/devices/${encodeURIComponent(params.deviceId)}`,
          );
          return ok({ deviceId: params.deviceId, device });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'm2c2.device_control',
      'Send a control command to a device. Requires confirm=true.',
      {
        deviceId: z.string(),
        command: z.string().describe('Command name understood by the device adapter (e.g. "on", "off", "set_brightness").'),
        value: z.unknown().optional(),
        confirm: z.boolean(),
      },
      async (input) => {
        try {
          const params = input as { deviceId: string; command: string; value?: unknown; confirm: boolean };
          if (params.confirm !== true) return fail('confirm=true required', 'CONFIRM_REQUIRED');
          const result = await post<Record<string, unknown>>(
            `/api/devices/${encodeURIComponent(params.deviceId)}/command`,
            { command: params.command, value: params.value },
          );
          log.info({ deviceId: params.deviceId, command: params.command }, 'device control sent');
          return ok({ deviceId: params.deviceId, result });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'm2c2.sensor_data',
      'Latest sensor readings for a device, or for all sensors if no deviceId is given.',
      { deviceId: z.string().optional() },
      async (input) => {
        try {
          const params = input as { deviceId?: string };
          const path = params.deviceId
            ? `/api/sensors/${encodeURIComponent(params.deviceId)}`
            : '/api/sensors';
          const data = await get<unknown>(path);
          return ok(data);
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'm2c2.camera_snapshot',
      'Trigger a snapshot capture from a camera. Returns the snapshot URL or base64 payload as the M2C2 API replies.',
      { cameraId: z.string() },
      async (input) => {
        try {
          const params = input as { cameraId: string };
          const data = await post<Record<string, unknown>>(
            `/api/cameras/${encodeURIComponent(params.cameraId)}/snapshot`,
            {},
          );
          return ok({ cameraId: params.cameraId, snapshot: data });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );
  },

  async healthCheck() {
    return { healthy: true };
  },
};

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export default m2c2Module;
export { m2c2Module };
