import { z } from 'zod';
import nodemailer, { type Transporter } from 'nodemailer';

import type { NexusModule } from '../../src/types.js';
import { ok, fail } from '../../src/types.js';

const SmtpSchema = z.object({
  host: z.string().min(1),
  port: z.number().int().positive().default(587),
  secure: z.boolean().default(false),
  user: z.string().optional(),
  pass: z.string().optional(),
  from: z.string().min(1),
});

const ImapSchema = z.object({
  host: z.string().min(1),
  port: z.number().int().positive().default(993),
  secure: z.boolean().default(true),
  user: z.string().min(1),
  pass: z.string().min(1),
  mailbox: z.string().default('INBOX'),
});

const ConfigSchema = z.object({
  enabled: z.boolean().optional().default(true),
  smtp: SmtpSchema.optional(),
  imap: ImapSchema.optional(),
  maxFetch: z.number().int().positive().default(25),
});

type Config = z.infer<typeof ConfigSchema>;

const emailModule: NexusModule<Config> = {
  name: 'email',
  version: '1.0.0',
  description:
    'Send email via SMTP and read email via IMAP. Both transports are optional; only configured ones expose tools.',
  configSchema: ConfigSchema,

  register(server, config, services) {
    const log = services.logger.child({ module: 'email' });

    let transporter: Transporter | null = null;
    if (config.smtp) {
      transporter = nodemailer.createTransport({
        host: config.smtp.host,
        port: config.smtp.port,
        secure: config.smtp.secure,
        auth: config.smtp.user
          ? { user: config.smtp.user, pass: config.smtp.pass ?? '' }
          : undefined,
      });
    } else {
      log.warn('SMTP not configured; email.send will be disabled');
    }

    server.tool(
      'email.send',
      'Send an email via SMTP. Requires `smtp` config block.',
      {
        to: z.union([z.string(), z.array(z.string())]).describe('Recipient(s).'),
        subject: z.string(),
        text: z.string().optional(),
        html: z.string().optional(),
        cc: z.union([z.string(), z.array(z.string())]).optional(),
        bcc: z.union([z.string(), z.array(z.string())]).optional(),
      },
      async (input) => {
        try {
          if (!transporter || !config.smtp) {
            return fail('SMTP not configured', 'SMTP_NOT_CONFIGURED');
          }
          const params = input as {
            to: string | string[];
            subject: string;
            text?: string;
            html?: string;
            cc?: string | string[];
            bcc?: string | string[];
          };
          if (!params.text && !params.html) {
            return fail('either text or html is required', 'BAD_INPUT');
          }
          const info = await transporter.sendMail({
            from: config.smtp.from,
            to: params.to,
            subject: params.subject,
            text: params.text,
            html: params.html,
            cc: params.cc,
            bcc: params.bcc,
          });
          return ok({ messageId: info.messageId, accepted: info.accepted, rejected: info.rejected });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'email.list_inbox',
      'List the most recent N messages in the configured IMAP mailbox. Returns subject, from, date, uid.',
      {
        limit: z.number().int().positive().max(100).optional(),
        mailbox: z.string().optional().describe('IMAP folder; defaults to config.imap.mailbox.'),
      },
      async (input) => {
        try {
          if (!config.imap) return fail('IMAP not configured', 'IMAP_NOT_CONFIGURED');
          const params = input as { limit?: number; mailbox?: string };
          const limit = params.limit ?? config.maxFetch;
          const messages = await withImap(config.imap, params.mailbox, async (client) => {
            const list: Array<{ uid: number; subject?: string; from?: string; date?: Date }> = [];
            for await (const msg of client.fetch(`${Math.max(1, 1)}:*`, {
              envelope: true,
              uid: true,
            })) {
              list.push({
                uid: Number(msg.uid),
                subject: msg.envelope?.subject,
                from: msg.envelope?.from?.[0]?.address,
                date: msg.envelope?.date,
              });
            }
            return list.slice(-limit).reverse();
          });
          return ok({ count: messages.length, messages });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'email.read_email',
      'Read the body of a single message by UID.',
      {
        uid: z.number().int().positive(),
        mailbox: z.string().optional(),
      },
      async (input) => {
        try {
          if (!config.imap) return fail('IMAP not configured', 'IMAP_NOT_CONFIGURED');
          const params = input as { uid: number; mailbox?: string };
          const result = await withImap(config.imap, params.mailbox, async (client) => {
            const msg = await client.fetchOne(String(params.uid), {
              envelope: true,
              source: true,
              uid: true,
            }, { uid: true });
            if (!msg) return null;
            return {
              uid: Number(msg.uid),
              subject: msg.envelope?.subject,
              from: msg.envelope?.from?.[0]?.address,
              to: msg.envelope?.to?.map((a) => a.address).filter(Boolean) ?? [],
              date: msg.envelope?.date,
              source: msg.source ? msg.source.toString('utf8') : undefined,
            };
          });
          if (!result) return fail(`message uid ${params.uid} not found`, 'NOT_FOUND');
          return ok(result);
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'email.search',
      'Search the mailbox by subject substring or from-address. Returns matching uids.',
      {
        subjectContains: z.string().optional(),
        from: z.string().optional(),
        sinceDays: z.number().int().positive().optional(),
        mailbox: z.string().optional(),
      },
      async (input) => {
        try {
          if (!config.imap) return fail('IMAP not configured', 'IMAP_NOT_CONFIGURED');
          const params = input as {
            subjectContains?: string;
            from?: string;
            sinceDays?: number;
            mailbox?: string;
          };
          const criteria: Record<string, unknown> = {};
          if (params.subjectContains) criteria.subject = params.subjectContains;
          if (params.from) criteria.from = params.from;
          if (params.sinceDays) {
            criteria.since = new Date(Date.now() - params.sinceDays * 86_400_000);
          }
          const uids = await withImap(config.imap, params.mailbox, async (client) => {
            const found = await client.search(criteria, { uid: true });
            return Array.isArray(found) ? Array.from(found) : [];
          });
          return ok({ count: uids.length, uids });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'email.health',
      'Verify SMTP and IMAP connectivity.',
      {},
      async () => {
        const out: { smtp?: { ok: boolean; error?: string }; imap?: { ok: boolean; error?: string } } = {};
        if (transporter) {
          try {
            await transporter.verify();
            out.smtp = { ok: true };
          } catch (error) {
            out.smtp = { ok: false, error: toMessage(error) };
          }
        }
        if (config.imap) {
          try {
            await withImap(config.imap, undefined, async () => 0);
            out.imap = { ok: true };
          } catch (error) {
            out.imap = { ok: false, error: toMessage(error) };
          }
        }
        return ok(out);
      },
    );
  },

  async healthCheck() {
    return { healthy: true };
  },
};

async function withImap<T>(
  cfg: z.infer<typeof ImapSchema>,
  mailbox: string | undefined,
  fn: (client: import('imapflow').ImapFlow) => Promise<T>,
): Promise<T> {
  const { ImapFlow } = await import('imapflow');
  const client = new ImapFlow({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    auth: { user: cfg.user, pass: cfg.pass },
    logger: false,
  });
  await client.connect();
  try {
    const lock = await client.getMailboxLock(mailbox ?? cfg.mailbox);
    try {
      return await fn(client);
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => undefined);
  }
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export default emailModule;
export { emailModule };
