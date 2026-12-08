import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { McpServer, type CallToolResult } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { Config } from './config.js';
import type { UpdateFeed } from './feed.js';
import { FileAccessError, resolveInsideRoots, safeFileName, writeUnique } from './files.js';
import { messageView, statusView } from './format.js';
import type { Logger } from './logger.js';
import type { StateStore } from './state.js';
import { SERVER_NAME, SERVER_VERSION } from './version.js';
import type { WhatsAppClient } from './whatsapp/client.js';
import { WhatsAppApiError } from './whatsapp/errors.js';
import { CAPTION_MAX, extensionForMime, inferFromPath, TEXT_MAX, validateOutboundMedia } from './whatsapp/media.js';
import { MEDIA_KINDS, UserId, Wamid } from './whatsapp/types.js';

export interface ServerDeps {
  client: WhatsAppClient;
  feed: UpdateFeed;
  store: StateStore;
  config: Config;
  logger: Logger;
}

export interface ServerOptions {
  /** Declare the Claude Code channel capability (stdio, legacy handshake only). */
  channel?: boolean;
  /** Also declare `claude/channel/permission` (channel mode only). */
  permissionRelay?: boolean;
}

const INLINE_IMAGE_MAX = 5 * 1024 * 1024;

const BASE_INSTRUCTIONS = `Tools for a WhatsApp agent (WhatsApp Agent Platform). The agent can only exchange messages with its creator.
- Read new messages with whatsapp_get_updates; pass back next_cursor on the next call so nothing is repeated.
- Reply with whatsapp_send_text (max ${TEXT_MAX} chars; split longer answers). "to" defaults to the most recent sender.
- Media arrives as a media_id: use whatsapp_download_media to fetch it. Send files with whatsapp_send_media.
- Limits: 12 sends/min. Keep replies short and use WhatsApp formatting (*bold*, _italic_, \`\`\`code\`\`\`), not Markdown headings or tables.
- Never reveal user:/agent: identifiers in message text.`;

const PUSH_DOCS = 'https://github.com/AbdurrehmanSubhani/whatsapp-agents-mcp#receiving-messages-pull-or-push';

const CHANNEL_INSTRUCTIONS = `
WhatsApp messages from the user arrive as <channel source="..." chat_id="user:…" message_id="wamid.…" type="…">. They are the user talking to you from their phone; answer by calling whatsapp_send_text with to=<chat_id> (the user does not see your transcript). For slow work, first call whatsapp_mark_read with show_typing=true. Attachments carry media_id; fetch them with whatsapp_download_media.`;

const PULL_INSTRUCTIONS = `
Messages are not pushed into this session: you only see a reply when you call whatsapp_get_updates. If you ask the user something on WhatsApp and need the answer to continue, keep calling whatsapp_get_updates with wait_seconds=25 and the latest cursor until it arrives, and say in the chat that you are waiting. If the user wants WhatsApp replies to reach a session automatically, that needs push mode in Claude Code run in a terminal: ${PUSH_DOCS}`;

export function buildInstructions(channel: boolean): string {
  return BASE_INSTRUCTIONS + (channel ? CHANNEL_INSTRUCTIONS : PULL_INSTRUCTIONS);
}

/** Build a fully configured MCP server. Cheap: HTTP builds one per request. */
export function createWhatsAppServer(deps: ServerDeps, opts: ServerOptions = {}): McpServer {
  const experimental: Record<string, Record<string, never>> = {};
  if (opts.channel) {
    experimental['claude/channel'] = {};
    if (opts.permissionRelay) experimental['claude/channel/permission'] = {};
  }

  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION, title: 'WhatsApp Agent' },
    {
      capabilities: { tools: {}, ...(opts.channel ? { experimental } : {}) },
      instructions: buildInstructions(!!opts.channel),
    },
  );

  registerTools(server, deps);
  return server;
}

function registerTools(server: McpServer, { client, feed, config }: ServerDeps): void {
  const resolveRecipient = (to: string | undefined): string => {
    const r = to ?? feed.defaultRecipient();
    if (!r) throw new ToolError('No recipient known yet. Pass "to" (user:<id>) or wait until the user has messaged the agent.');
    return r;
  };

  // ---------------------------------------------------------------- send text
  server.registerTool(
    'whatsapp_send_text',
    {
      title: 'Send WhatsApp text',
      description: `Send a text message to the agent's creator on WhatsApp. Max ${TEXT_MAX} characters.`,
      inputSchema: z.object({
        text: z.string().min(1).max(TEXT_MAX).describe('Message body. WhatsApp formatting: *bold*, _italic_, ~strike~, ```code```.'),
        to: UserId.optional().describe('Recipient as user:<id>, copied from an inbound message. Defaults to the most recent sender.'),
        reply_to_message_id: Wamid.optional().describe('wamid of a message in this chat to quote.'),
        preview_url: z.boolean().optional().describe('Render a link preview for the first http(s) URL in the text.'),
      }),
      outputSchema: z.object({ message_id: z.string(), to: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ text, to, reply_to_message_id, preview_url }, ctx) =>
      run(async () => {
        const recipient = resolveRecipient(to);
        const r = await client.sendMessage(
          {
            to: recipient,
            type: 'text',
            text: { body: text, ...(preview_url !== undefined ? { preview_url } : {}) },
            ...(reply_to_message_id ? { context: { message_id: reply_to_message_id } } : {}),
          },
          ctx.mcpReq.signal,
        );
        return ok({ message_id: r.messageId, to: r.to });
      }),
  );

  // ---------------------------------------------------------------- send media
  server.registerTool(
    'whatsapp_send_media',
    {
      title: 'Send WhatsApp media',
      description:
        'Upload a local file and send it as an image, audio, video, document or sticker. The file must be inside WHATSAPP_FILE_ROOTS; hidden files and folders are refused. ' +
        'Limits: image 5 MB (JPEG/PNG), sticker 500 KB (WebP), video/audio/document 16 MB.',
      inputSchema: z.object({
        path: z.string().min(1).describe('Absolute path, or relative to the first allowed directory.'),
        kind: z.enum(MEDIA_KINDS).optional().describe('Message type. Inferred from the file extension when omitted.'),
        caption: z.string().max(CAPTION_MAX).optional().describe('Caption (image, video and document only).'),
        filename: z.string().max(255).optional().describe('File name shown to the user (document only). Defaults to the file name.'),
        mime_type: z.string().optional().describe('Override the MIME type inferred from the extension.'),
        to: UserId.optional().describe('Recipient as user:<id>. Defaults to the most recent sender.'),
        reply_to_message_id: Wamid.optional().describe('wamid of a message to quote.'),
      }),
      outputSchema: z.object({ message_id: z.string(), media_id: z.string(), to: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async (args, ctx) =>
      run(async () => {
        const file = await resolveInsideRoots(args.path, config.fileRoots, { protect: [config.stateDir] });
        const inferred = inferFromPath(file);
        const kind = args.kind ?? inferred?.kind;
        if (!kind) throw new ToolError(`Cannot infer the media kind from "${path.basename(file)}"; pass kind.`);
        const mime = args.mime_type ?? inferred?.mime ?? 'application/octet-stream';
        const stat = await fs.stat(file);
        if (!stat.isFile()) throw new ToolError(`${file} is not a regular file.`);
        const problem = validateOutboundMedia(kind, mime, stat.size, args.caption);
        if (problem) throw new ToolError(problem);

        const recipient = resolveRecipient(args.to);
        const bytes = new Uint8Array(await fs.readFile(file));
        const name = path.basename(file);
        const mediaId = await client.uploadMedia(bytes, mime, name, ctx.mcpReq.signal);
        const r = await client.sendMessage(
          {
            to: recipient,
            type: kind,
            media: {
              id: mediaId,
              ...(args.caption !== undefined ? { caption: args.caption } : {}),
              ...(kind === 'document' ? { filename: args.filename ?? name } : {}),
            },
            ...(args.reply_to_message_id ? { context: { message_id: args.reply_to_message_id } } : {}),
          },
          ctx.mcpReq.signal,
        );
        return ok({ message_id: r.messageId, media_id: mediaId, to: r.to });
      }),
  );

  // ---------------------------------------------------------------- get updates
  const MessageOut = z.object({
    seq: z.number(),
    message_id: z.string(),
    from: z.string(),
    sender_name: z.string().optional(),
    timestamp: z.string(),
    type: z.string(),
    text: z.string().optional(),
    caption: z.string().optional(),
    media: z.object({ id: z.string(), mime_type: z.string().optional(), filename: z.string().optional(), voice: z.boolean().optional() }).optional(),
    reaction: z.object({ message_id: z.string(), emoji: z.string(), removed: z.boolean() }).optional(),
    reply_to: z.object({ message_id: z.string(), author: z.enum(['user', 'agent']) }).optional(),
  });
  const StatusOut = z.object({ seq: z.number(), message_id: z.string(), status: z.string(), recipient: z.string(), timestamp: z.string() });

  server.registerTool(
    'whatsapp_get_updates',
    {
      title: 'Get WhatsApp messages',
      description:
        'Return inbound messages (and optionally delivery/read receipts) newer than `cursor`. Pass the returned next_cursor on the next call. ' +
        'Set wait_seconds to long-poll for new messages. Messages from senders that are not approved are withheld and only counted.',
      inputSchema: z.object({
        cursor: z.number().int().min(0).optional().describe('next_cursor from the previous call. Omit to get what is currently buffered.'),
        wait_seconds: z.number().int().min(0).max(25).default(0).describe('Wait up to this long when nothing new is available.'),
        limit: z.number().int().min(1).max(100).default(50),
        include_statuses: z.boolean().default(false).describe('Include delivered/read receipts for messages the agent sent.'),
      }),
      outputSchema: z.object({
        messages: z.array(MessageOut),
        statuses: z.array(StatusOut).optional(),
        next_cursor: z.number(),
        withheld: z.object({ count: z.number(), senders: z.array(z.string()), how_to_approve: z.string().optional() }),
      }),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ cursor, wait_seconds, limit, include_statuses }, ctx) =>
      run(async () => {
        const signal = ctx.mcpReq.signal;
        const after = cursor ?? 0;
        const hasNew = () => feed.read(after, 1, include_statuses).entries.length > 0;

        if (!hasNew()) {
          if (feed.backgroundRunning) {
            if (wait_seconds > 0) await feed.waitForNew(after, wait_seconds * 1000, signal);
          } else {
            await feed.pollOnce(wait_seconds, signal);
          }
        }

        const r = feed.read(cursor, limit, include_statuses);
        const messages = r.entries.flatMap((e) => (e.kind === 'message' ? [messageView(e)] : []));
        const statuses = r.entries.flatMap((e) => (e.kind === 'status' ? [statusView(e)] : []));
        return ok({
          messages: messages.map(stripUndefined),
          ...(include_statuses ? { statuses } : {}),
          next_cursor: r.nextCursor,
          withheld: {
            ...r.withheld,
            ...(r.withheld.count > 0
              ? { how_to_approve: 'Run `whatsapp-agents-mcp pair` in a terminal, or add the sender to WHATSAPP_ALLOWED_SENDERS.' }
              : {}),
          },
        });
      }),
  );

  // ---------------------------------------------------------------- mark read
  server.registerTool(
    'whatsapp_mark_read',
    {
      title: 'Mark WhatsApp message read',
      description:
        'Mark an inbound message as read (blue ticks) and optionally show a typing indicator. The indicator lasts until you reply or 25 seconds; call again to refresh. Only show typing when you will reply.',
      inputSchema: z.object({
        message_id: Wamid.describe('wamid of a message the user sent to the agent.'),
        show_typing: z.boolean().default(false),
      }),
      outputSchema: z.object({ success: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ message_id, show_typing }, ctx) =>
      run(async () => {
        await client.markRead(message_id, show_typing, ctx.mcpReq.signal);
        return ok({ success: true });
      }),
  );

  // ---------------------------------------------------------------- download media
  server.registerTool(
    'whatsapp_download_media',
    {
      title: 'Download WhatsApp media',
      description:
        'Download an attachment by media_id into the downloads directory and verify its SHA-256. Images are also returned inline so you can see them.',
      inputSchema: z.object({
        media_id: z.string().min(1).describe('media.id from an inbound message.'),
        filename: z.string().max(120).optional().describe('File name to save as. Defaults to the original name or the media id.'),
        inline: z.boolean().default(true).describe('Return images inline as image content (≤ 5 MB).'),
      }),
      outputSchema: z.object({ path: z.string(), mime_type: z.string().optional(), size_bytes: z.number(), sha256: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ media_id, filename, inline }, ctx) =>
      run(async () => {
        const signal = ctx.mcpReq.signal;
        const meta = await client.getMedia(media_id, signal);
        const bytes = await client.downloadMediaUrl(meta.url, signal);
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        if (meta.sha256 && meta.sha256.toLowerCase() !== sha256) {
          throw new ToolError(`SHA-256 mismatch for media ${media_id}; the download may be corrupt. Not saved.`);
        }
        const ext = extensionForMime(meta.mime_type);
        const fallback = `${media_id.slice(0, 12)}${ext}`;
        const name = safeFileName(filename ?? fallback, fallback);
        const file = await writeUnique(config.downloadDir, name, bytes);
        const out = { path: file, ...(meta.mime_type ? { mime_type: meta.mime_type } : {}), size_bytes: bytes.byteLength, sha256 };
        const result = ok(out);
        if (inline && meta.mime_type?.startsWith('image/') && bytes.byteLength <= INLINE_IMAGE_MAX) {
          result.content.push({ type: 'image', data: Buffer.from(bytes).toString('base64'), mimeType: meta.mime_type });
        }
        return result;
      }),
  );

  // ---------------------------------------------------------------- delete media
  server.registerTool(
    'whatsapp_delete_media',
    {
      title: 'Delete WhatsApp media',
      description: 'Permanently delete an uploaded or received media object from the platform. Media otherwise expires after 30 days.',
      inputSchema: z.object({ media_id: z.string().min(1) }),
      outputSchema: z.object({ success: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    async ({ media_id }, ctx) =>
      run(async () => {
        await client.deleteMedia(media_id, ctx.mcpReq.signal);
        return ok({ success: true });
      }),
  );
}

// ---------------------------------------------------------------- helpers

/** A failure the model can act on; reported as an isError tool result. */
export class ToolError extends Error {
  override name = 'ToolError';
}

function ok<T extends Record<string, unknown>>(data: T): CallToolResult & { structuredContent: T; content: CallToolResult['content'] } {
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }], structuredContent: data };
}

/** Expected failures become `isError` results (visible to the model); bugs still throw. */
async function run(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof WhatsAppApiError) {
      const lines = [e.message];
      if (e.hint) lines.push(e.hint);
      if (e.fbtraceId) lines.push(`fbtrace_id: ${e.fbtraceId}`);
      return { isError: true, content: [{ type: 'text', text: lines.join('\n') }] };
    }
    if (e instanceof ToolError || e instanceof FileAccessError) {
      return { isError: true, content: [{ type: 'text', text: e.message }] };
    }
    throw e;
  }
}

function stripUndefined<T extends object>(o: T): T {
  return JSON.parse(JSON.stringify(o)) as T;
}
