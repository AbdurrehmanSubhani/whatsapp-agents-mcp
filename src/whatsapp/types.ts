import { z } from 'zod';

/**
 * Wire schemas for the WhatsApp Agent Platform API v1. Objects are "loose" so that
 * fields the platform adds later pass through instead of failing validation.
 */

export const ParticipantId = z.string().regex(/^(user|agent):\d+$/, 'expected <type>:<id>, e.g. user:50972923564215');
export const UserId = z.string().regex(/^user:\d+$/, 'expected user:<id>, e.g. user:50972923564215');
export const Wamid = z.string().startsWith('wamid.', 'expected a WhatsApp message id (wamid.…)');

const InboundMedia = z.looseObject({
  id: z.string(),
  mime_type: z.string().optional(),
  sha256: z.string().optional(),
  caption: z.string().optional(),
  filename: z.string().optional(),
  voice: z.boolean().optional(),
  animated: z.boolean().optional(),
});
export type InboundMedia = z.infer<typeof InboundMedia>;

export const MEDIA_KINDS = ['image', 'audio', 'video', 'document', 'sticker'] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];

export const InboundMessage = z.looseObject({
  from: z.string(),
  id: z.string(),
  timestamp: z.string(),
  type: z.string(),
  context: z.looseObject({ id: z.string(), from: z.string() }).optional(),
  text: z.looseObject({ body: z.string() }).optional(),
  image: InboundMedia.optional(),
  audio: InboundMedia.optional(),
  video: InboundMedia.optional(),
  document: InboundMedia.optional(),
  sticker: InboundMedia.optional(),
  reaction: z.looseObject({ message_id: z.string(), emoji: z.string() }).optional(),
});
export type InboundMessage = z.infer<typeof InboundMessage>;

export const StatusUpdate = z.looseObject({
  id: z.string(),
  status: z.string(),
  recipient_id: z.string(),
  timestamp: z.string(),
});
export type StatusUpdate = z.infer<typeof StatusUpdate>;

export const Contact = z.looseObject({
  wa_id: z.string(),
  profile: z.looseObject({ name: z.string() }).optional(),
});

export const UpdatesResponse = z.looseObject({
  object: z.string().optional(),
  entry: z
    .array(
      z.looseObject({
        id: z.string(),
        changes: z.array(
          z.looseObject({
            field: z.string(),
            value: z.looseObject({
              messaging_product: z.string().optional(),
              contacts: z.array(Contact).optional(),
              messages: z.array(InboundMessage).default([]),
              statuses: z.array(StatusUpdate).default([]),
            }),
          }),
        ),
      }),
    )
    .default([]),
  next_offset: z.number().int(),
});
export type UpdatesResponse = z.infer<typeof UpdatesResponse>;

export const SendResponse = z.looseObject({
  messaging_product: z.string().optional(),
  contacts: z.array(z.looseObject({ input: z.string(), wa_id: z.string() })).default([]),
  messages: z.array(z.looseObject({ id: z.string() })).min(1),
});
export type SendResponse = z.infer<typeof SendResponse>;

export const MediaMetadata = z.looseObject({
  url: z.url(),
  mime_type: z.string().optional(),
  sha256: z.string().optional(),
  file_size: z.number().int().optional(),
  id: z.string(),
  messaging_product: z.string().optional(),
});
export type MediaMetadata = z.infer<typeof MediaMetadata>;

export const UploadResponse = z.looseObject({ id: z.string() });
export const SuccessResponse = z.looseObject({ success: z.boolean() });

export type OutboundMessage =
  | { to: string; type: 'text'; text: { body: string; preview_url?: boolean }; context?: { message_id: string } }
  | {
      to: string;
      type: MediaKind;
      media: { id: string; caption?: string; filename?: string };
      context?: { message_id: string };
    };
