import { z } from 'zod';

import type { NexusModule } from '../../src/types.js';
import { ok, fail } from '../../src/types.js';

const BotConfigSchema = z.object({
  id: z.string().describe('Logical bot id used by callers (e.g. "default", "atlas", "ares").'),
  token: z.string().describe('Bot token from BotFather. Use ${ENV_VAR} for secrets.'),
  defaultChatId: z.union([z.string(), z.number()]).optional(),
});

const ConfigSchema = z.object({
  enabled: z.boolean().optional().default(true),
  bots: z.array(BotConfigSchema).default([]),
  apiBase: z.string().default('https://api.telegram.org'),
  pollUpdates: z.boolean().default(false),
  pollIntervalMs: z.number().int().positive().default(5000),
});

type Config = z.infer<typeof ConfigSchema>;
type Bot = z.infer<typeof BotConfigSchema>;

const telegramModule: NexusModule<Config> = {
  name: 'telegram',
  version: '1.0.0',
  description:
    'Send messages, photos, and documents through one or more Telegram bots. Emits `telegram.message_received` on the event bus when polling is enabled.',
  configSchema: ConfigSchema,

  register(server, config, services) {
    const log = services.logger.child({ module: 'telegram' });
    const botMap = new Map<string, Bot>();
    for (const b of config.bots ?? []) {
      if (b.token && b.token.length > 0) botMap.set(b.id, b);
    }
    if (botMap.size === 0) {
      log.warn('telegram module loaded with no bots configured');
    }

    const apiBase = config.apiBase.replace(/\/$/, '');
    const offsets = new Map<string, number>();

    const callApi = async <T>(
      botId: string,
      method: string,
      params: Record<string, unknown>,
    ): Promise<T> => {
      const bot = botMap.get(botId);
      if (!bot) throw new Error(`bot "${botId}" is not configured`);
      const url = `${apiBase}/bot${bot.token}/${method}`;
      const response = await services.httpClient.request<{
        ok: boolean;
        result?: T;
        description?: string;
      }>(url, { method: 'POST', body: params, timeoutMs: 15_000 });
      if (!response.ok || !response.data.ok) {
        throw new Error(
          `telegram api ${method} failed: ${response.data.description ?? `HTTP ${response.status}`}`,
        );
      }
      return response.data.result as T;
    };

    server.tool(
      'telegram.list_bots',
      'List the configured Telegram bots that can be used as `botId` in other telegram tools.',
      {},
      async () =>
        ok({
          count: botMap.size,
          bots: Array.from(botMap.values()).map((b) => ({
            id: b.id,
            defaultChatId: b.defaultChatId,
          })),
        }),
    );

    server.tool(
      'telegram.send_message',
      'Send a text message via the named bot. If `chatId` is omitted, uses the bot\'s defaultChatId.',
      {
        botId: z.string().optional().default('default').describe('Logical bot id from list_bots.'),
        chatId: z
          .union([z.string(), z.number()])
          .optional()
          .describe('Telegram chat id. Falls back to bot.defaultChatId.'),
        text: z.string().min(1).describe('Message text. Up to 4096 chars.'),
        parseMode: z
          .enum(['Markdown', 'MarkdownV2', 'HTML'])
          .optional()
          .describe('Optional formatting mode.'),
        disableNotification: z.boolean().optional(),
      },
      async (input) => {
        try {
          const params = input as {
            botId?: string;
            chatId?: string | number;
            text: string;
            parseMode?: string;
            disableNotification?: boolean;
          };
          const botId = params.botId ?? 'default';
          const bot = botMap.get(botId);
          if (!bot) return fail(`bot "${botId}" not configured`, 'BOT_NOT_FOUND');
          const chatId = params.chatId ?? bot.defaultChatId;
          if (chatId === undefined) {
            return fail('no chatId provided and bot has no defaultChatId', 'CHAT_ID_REQUIRED');
          }
          const result = await callApi<{ message_id: number }>(botId, 'sendMessage', {
            chat_id: chatId,
            text: params.text,
            parse_mode: params.parseMode,
            disable_notification: params.disableNotification,
          });
          return ok({ botId, chatId, messageId: result.message_id });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'telegram.send_photo',
      'Send a photo by URL or by base64 data. URL is preferred for large images.',
      {
        botId: z.string().optional().default('default'),
        chatId: z.union([z.string(), z.number()]).optional(),
        photoUrl: z.string().url().optional().describe('Public URL of the photo.'),
        caption: z.string().optional(),
      },
      async (input) => {
        try {
          const params = input as {
            botId?: string;
            chatId?: string | number;
            photoUrl?: string;
            caption?: string;
          };
          const botId = params.botId ?? 'default';
          const bot = botMap.get(botId);
          if (!bot) return fail(`bot "${botId}" not configured`, 'BOT_NOT_FOUND');
          if (!params.photoUrl) return fail('photoUrl is required', 'BAD_INPUT');
          const chatId = params.chatId ?? bot.defaultChatId;
          if (chatId === undefined) {
            return fail('no chatId provided and bot has no defaultChatId', 'CHAT_ID_REQUIRED');
          }
          const result = await callApi<{ message_id: number }>(botId, 'sendPhoto', {
            chat_id: chatId,
            photo: params.photoUrl,
            caption: params.caption,
          });
          return ok({ botId, chatId, messageId: result.message_id });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'telegram.send_document',
      'Send a document by URL.',
      {
        botId: z.string().optional().default('default'),
        chatId: z.union([z.string(), z.number()]).optional(),
        documentUrl: z.string().url(),
        caption: z.string().optional(),
      },
      async (input) => {
        try {
          const params = input as {
            botId?: string;
            chatId?: string | number;
            documentUrl: string;
            caption?: string;
          };
          const botId = params.botId ?? 'default';
          const bot = botMap.get(botId);
          if (!bot) return fail(`bot "${botId}" not configured`, 'BOT_NOT_FOUND');
          const chatId = params.chatId ?? bot.defaultChatId;
          if (chatId === undefined) {
            return fail('no chatId provided and bot has no defaultChatId', 'CHAT_ID_REQUIRED');
          }
          const result = await callApi<{ message_id: number }>(botId, 'sendDocument', {
            chat_id: chatId,
            document: params.documentUrl,
            caption: params.caption,
          });
          return ok({ botId, chatId, messageId: result.message_id });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'telegram.get_updates',
      'Fetch new updates (incoming messages) from Telegram for the named bot. Updates older than the stored offset are skipped.',
      {
        botId: z.string().optional().default('default'),
        timeoutSec: z.number().int().min(0).max(50).optional().default(0),
        limit: z.number().int().min(1).max(100).optional().default(20),
      },
      async (input) => {
        try {
          const params = input as { botId?: string; timeoutSec?: number; limit?: number };
          const botId = params.botId ?? 'default';
          const bot = botMap.get(botId);
          if (!bot) return fail(`bot "${botId}" not configured`, 'BOT_NOT_FOUND');
          const offset = (offsets.get(botId) ?? 0) + 1;
          const updates = await callApi<TelegramUpdate[]>(botId, 'getUpdates', {
            offset,
            timeout: params.timeoutSec ?? 0,
            limit: params.limit ?? 20,
          });
          if (updates.length > 0) {
            const last = updates[updates.length - 1]!;
            offsets.set(botId, last.update_id);
            for (const u of updates) {
              if (u.message) {
                services.eventBus.emit('telegram.message_received', { botId, update: u });
              }
            }
          }
          return ok({ botId, count: updates.length, updates });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'telegram.get_chat_info',
      'Get info about a chat (title, type, member count for groups).',
      {
        botId: z.string().optional().default('default'),
        chatId: z.union([z.string(), z.number()]),
      },
      async (input) => {
        try {
          const params = input as { botId?: string; chatId: string | number };
          const botId = params.botId ?? 'default';
          const bot = botMap.get(botId);
          if (!bot) return fail(`bot "${botId}" not configured`, 'BOT_NOT_FOUND');
          const result = await callApi<Record<string, unknown>>(botId, 'getChat', {
            chat_id: params.chatId,
          });
          return ok({ botId, chat: result });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'telegram.set_webhook',
      'Configure the webhook URL Telegram will POST updates to. Pass empty string to clear.',
      {
        botId: z.string().optional().default('default'),
        url: z.string().describe('Public HTTPS URL or empty string to clear.'),
        confirm: z.boolean().describe('Must be true to apply.'),
      },
      async (input) => {
        try {
          const params = input as { botId?: string; url: string; confirm: boolean };
          if (params.confirm !== true) return fail('confirm=true required', 'CONFIRM_REQUIRED');
          const botId = params.botId ?? 'default';
          const bot = botMap.get(botId);
          if (!bot) return fail(`bot "${botId}" not configured`, 'BOT_NOT_FOUND');
          const result = await callApi<boolean>(botId, 'setWebhook', { url: params.url });
          return ok({ botId, applied: result, url: params.url });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    if (config.pollUpdates && botMap.size > 0) {
      const startPolling = (): void => {
        for (const bot of botMap.values()) {
          startPollingFor(bot, config, services, offsets, callApi, log).catch((error: unknown) => {
            log.error({ bot: bot.id, error }, 'polling loop crashed');
          });
        }
      };
      startPolling();
    }
  },

  async healthCheck() {
    return { healthy: true };
  },
};

interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id: number;
    chat: { id: number | string; type: string; title?: string };
    from?: { id: number; username?: string };
    text?: string;
    date: number;
  };
}

async function startPollingFor(
  bot: Bot,
  config: Config,
  services: { logger: import('pino').Logger; eventBus: import('../../src/utils/event-bus.js').EventBus },
  offsets: Map<string, number>,
  callApi: <T>(botId: string, method: string, params: Record<string, unknown>) => Promise<T>,
  log: import('pino').Logger,
): Promise<void> {
  log.info({ bot: bot.id, intervalMs: config.pollIntervalMs }, 'starting telegram poller');
  const tick = async (): Promise<void> => {
    try {
      const offset = (offsets.get(bot.id) ?? 0) + 1;
      const updates = await callApi<TelegramUpdate[]>(bot.id, 'getUpdates', {
        offset,
        timeout: 0,
        limit: 50,
      });
      if (updates.length > 0) {
        offsets.set(bot.id, updates[updates.length - 1]!.update_id);
        for (const u of updates) {
          if (u.message) services.eventBus.emit('telegram.message_received', { botId: bot.id, update: u });
        }
      }
    } catch (error) {
      log.warn({ bot: bot.id, error }, 'poll tick failed');
    }
  };
  setInterval(() => {
    void tick();
  }, config.pollIntervalMs);
  void tick();
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export default telegramModule;
export { telegramModule };
