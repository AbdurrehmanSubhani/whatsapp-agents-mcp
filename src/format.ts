import type { MessageEntry, StatusEntry } from './feed.js';
import { MEDIA_KINDS, type InboundMedia, type MediaKind } from './whatsapp/types.js';

export interface MessageView {
  seq: number;
  message_id: string;
  from: string;
  sender_name?: string | undefined;
  timestamp: string;
  type: string;
  text?: string | undefined;
  caption?: string | undefined;
  media?: { id: string; mime_type?: string | undefined; filename?: string | undefined; voice?: boolean | undefined } | undefined;
  reaction?: { message_id: string; emoji: string; removed: boolean } | undefined;
  reply_to?: { message_id: string; author: 'user' | 'agent' } | undefined;
}

export interface StatusView {
  seq: number;
  message_id: string;
  status: string;
  recipient: string;
  timestamp: string;
}

const iso = (unixSeconds: string) => {
  const n = Number(unixSeconds);
  return Number.isFinite(n) ? new Date(n * 1000).toISOString() : unixSeconds;
};

export function mediaOf(m: MessageEntry['message']): { kind: MediaKind; media: InboundMedia } | undefined {
  for (const kind of MEDIA_KINDS) {
    const media = m[kind];
    if (m.type === kind && media) return { kind, media };
  }
  return undefined;
}

export function messageView(e: MessageEntry): MessageView {
  const m = e.message;
  const media = mediaOf(m);
  return {
    seq: e.seq,
    message_id: m.id,
    from: m.from,
    sender_name: e.senderName,
    timestamp: iso(m.timestamp),
    type: m.type,
    text: m.text?.body,
    caption: media?.media.caption,
    media: media && {
      id: media.media.id,
      mime_type: media.media.mime_type,
      filename: media.media.filename,
      voice: media.media.voice,
    },
    reaction: m.reaction && { message_id: m.reaction.message_id, emoji: m.reaction.emoji, removed: m.reaction.emoji === '' },
    reply_to: m.context && { message_id: m.context.id, author: m.context.from.startsWith('agent:') ? 'agent' : 'user' },
  };
}

export function statusView(e: StatusEntry): StatusView {
  return { seq: e.seq, message_id: e.status.id, status: e.status.status, recipient: e.status.recipient_id, timestamp: iso(e.status.timestamp) };
}

/** Body of a channel notification: what Claude reads inside the <channel> tag. */
export function channelContent(e: MessageEntry): string {
  const m = e.message;
  if (m.type === 'text') return m.text?.body ?? '';
  if (m.type === 'reaction' && m.reaction) {
    return m.reaction.emoji ? `[reacted ${m.reaction.emoji} to message ${m.reaction.message_id}]` : `[removed a reaction from message ${m.reaction.message_id}]`;
  }
  const media = mediaOf(m);
  if (media) {
    const label = media.kind === 'audio' && media.media.voice ? 'voice note' : media.kind;
    const name = media.media.filename ? ` "${media.media.filename}"` : '';
    const caption = media.media.caption ? `\n${media.media.caption}` : '';
    return `[${label}${name} attached; fetch it with whatsapp_download_media media_id=${media.media.id}]${caption}`;
  }
  return `[unsupported message type: ${m.type}]`;
}

/** Channel `meta`: string values, identifier keys only (others are dropped by Claude Code). */
export function channelMeta(e: MessageEntry): Record<string, string> {
  const m = e.message;
  const meta: Record<string, string> = {
    chat_id: m.from,
    message_id: m.id,
    type: m.type,
    ts: iso(m.timestamp),
  };
  if (e.senderName) meta.sender_name = e.senderName;
  const media = mediaOf(m);
  if (media) meta.media_id = media.media.id;
  if (m.context) meta.reply_to = m.context.id;
  return meta;
}
