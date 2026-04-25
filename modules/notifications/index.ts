import { z } from 'zod';

import type { NexusModule } from '../../src/types.js';
import { ok, fail } from '../../src/types.js';

const RouteSchema = z.object({
  name: z.string().describe('Friendly route name (e.g. "ops-telegram", "alerts-email").'),
  channel: z.enum(['telegram', 'email', 'log']),
  config: z.record(z.string(), z.unknown()).default({}),
});

const ConfigSchema = z.object({
  enabled: z.boolean().optional().default(true),
  routes: z.array(RouteSchema).default([]),
});

type Config = z.infer<typeof ConfigSchema>;
type Route = z.infer<typeof RouteSchema>;

const notificationsModule: NexusModule<Config> = {
  name: 'notifications',
  version: '1.0.0',
  description:
    'Channel-agnostic notification dispatcher. Sends through telegram/email/log via events on the bus — never imports those modules directly.',
  configSchema: ConfigSchema,

  register(server, config, services) {
    const log = services.logger.child({ module: 'notifications' });
    const routes = new Map<string, Route>();
    for (const r of config.routes ?? []) routes.set(r.name, r);

    services.eventBus.on<{ botId: string; update: { message?: { text?: string; chat: { id: number | string } } } }>(
      'telegram.message_received',
      ({ botId, update }) => {
        const text = update.message?.text;
        if (!text) return;
        log.info({ botId, chatId: update.message?.chat.id, text }, 'incoming telegram message observed');
      },
    );

    server.tool(
      'notifications.list_routes',
      'List configured notification routes (channel + name).',
      {},
      async () => {
        return ok({
          count: routes.size,
          routes: Array.from(routes.values()).map((r) => ({
            name: r.name,
            channel: r.channel,
          })),
        });
      },
    );

    server.tool(
      'notifications.send',
      'Send a notification via a named route. The route\'s channel determines which event is emitted on the bus; the channel module (telegram/email) handles delivery via its own listener (or is invoked separately by the agent calling `<channel>.send_*` directly).',
      {
        route: z.string().describe('Route name from list_routes.'),
        title: z.string().min(1),
        body: z.string().min(1),
        priority: z.enum(['low', 'normal', 'high', 'critical']).optional().default('normal'),
      },
      async (input) => {
        try {
          const params = input as { route: string; title: string; body: string; priority?: string };
          const route = routes.get(params.route);
          if (!route) return fail(`route "${params.route}" not configured`, 'ROUTE_NOT_FOUND');
          const payload = {
            route: route.name,
            channel: route.channel,
            config: route.config,
            title: params.title,
            body: params.body,
            priority: params.priority ?? 'normal',
            timestamp: new Date().toISOString(),
          };
          services.eventBus.emit('notifications.dispatch', payload);
          if (route.channel === 'log') {
            log.info({ payload }, 'notification (log channel)');
          }
          return ok({ dispatched: true, route: route.name, channel: route.channel });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'notifications.broadcast',
      'Send the same notification through every configured route.',
      {
        title: z.string().min(1),
        body: z.string().min(1),
        priority: z.enum(['low', 'normal', 'high', 'critical']).optional().default('normal'),
      },
      async (input) => {
        try {
          const params = input as { title: string; body: string; priority?: string };
          const dispatched: string[] = [];
          for (const route of routes.values()) {
            services.eventBus.emit('notifications.dispatch', {
              route: route.name,
              channel: route.channel,
              config: route.config,
              title: params.title,
              body: params.body,
              priority: params.priority ?? 'normal',
              timestamp: new Date().toISOString(),
            });
            dispatched.push(route.name);
          }
          return ok({ dispatched: dispatched.length, routes: dispatched });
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

export default notificationsModule;
export { notificationsModule };
