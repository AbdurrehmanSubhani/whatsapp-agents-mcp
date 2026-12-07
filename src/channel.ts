import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { MessageEntry } from './feed.js';
import { channelContent, channelMeta } from './format.js';
import type { ServerDeps } from './server.js';
import { Mutex } from './whatsapp/rateLimiter.js';

/** Claude Code channel contract: https://code.claude.com/docs/en/channels-reference */
export const CHANNEL_NOTIFICATION = 'notifications/claude/channel';
export const PERMISSION_REQUEST = 'notifications/claude/channel/permission_request';
export const PERMISSION_VERDICT = 'notifications/claude/channel/permission';

/** "yes abcde" / "no abcde". IDs are five lowercase letters a–z without "l". */
export const VERDICT_RE = /^\s*(y|yes|n|no)\s+([a-km-z]{5})\s*$/i;

const PermissionRequestParams = z.object({
  request_id: z.string(),
  tool_name: z.string(),
  description: z.string(),
  input_preview: z.string(),
});

const PENDING_TTL_MS = 10 * 60 * 1000;

/**
 * Forward approved inbound messages to Claude Code as channel events and, optionally,
 * relay tool-permission prompts to WhatsApp. Returns a detach function.
 *
 * Only senders the feed approved ever reach here (sender gating happens in UpdateFeed),
 * which is what makes enabling permission relay safe.
 */
export function attachChannel(server: McpServer, deps: ServerDeps, opts: { permissionRelay: boolean }): () => void {
  const { feed, client, logger } = deps;
  const order = new Mutex(); // keep notifications in arrival order
  const pending = new Map<string, number>(); // request_id → expiry

  if (opts.permissionRelay) {
    server.server.setNotificationHandler(PERMISSION_REQUEST, { params: PermissionRequestParams }, async (p) => {
      const to = feed.defaultRecipient();
      if (!to) {
        logger.warn('permission request not relayed: no known recipient yet', { tool: p.tool_name });
        return;
      }
      pending.set(p.request_id, Date.now() + PENDING_TTL_MS);
      // description/input_preview come from the model's tool call: show them as data, truncated.
      const preview = p.input_preview.length > 600 ? `${p.input_preview.slice(0, 600)}…` : p.input_preview;
      const text = `Your agent wants to use *${p.tool_name}*\n${p.description}\n\n\`\`\`${preview}\`\`\`\n\nReply "yes ${p.request_id}" or "no ${p.request_id}".`;
      try {
        await client.sendMessage({ to, type: 'text', text: { body: text.slice(0, 4096) } });
      } catch (e) {
        logger.error('failed to relay permission request', { error: (e as Error).message });
      }
    });
  }

  const onMessage = (e: MessageEntry) =>
    void order
      .run(async () => {
        if (opts.permissionRelay && e.message.type === 'text') {
          const m = VERDICT_RE.exec(e.message.text?.body ?? '');
          const id = m?.[2]?.toLowerCase();
          const expiry = id ? pending.get(id) : undefined;
          if (id && expiry && expiry > Date.now()) {
            pending.delete(id);
            const behavior = m![1]!.toLowerCase().startsWith('y') ? 'allow' : 'deny';
            await server.server.notification({ method: PERMISSION_VERDICT, params: { request_id: id, behavior } });
            logger.info('permission verdict relayed', { request_id: id, behavior });
            return;
          }
        }
        await server.server.notification({ method: CHANNEL_NOTIFICATION, params: { content: channelContent(e), meta: channelMeta(e) } });
      })
      .catch((err: unknown) => logger.error('failed to push channel event', { error: (err as Error).message }));

  feed.on('message', onMessage);
  return () => {
    feed.off('message', onMessage);
    if (opts.permissionRelay) server.server.removeNotificationHandler(PERMISSION_REQUEST);
  };
}
