import path from 'node:path';
import type { MediaKind } from './types.js';

/** Limits and accepted types from the manual, section 4 ("Accepted media types"). */
export const TEXT_MAX = 4096;
export const CAPTION_MAX = 1024;

const MB = 1024 * 1024;
export const SIZE_LIMIT: Record<MediaKind, number> = {
  image: 5 * MB,
  sticker: 500 * 1024,
  video: 16 * MB,
  audio: 16 * MB,
  document: 16 * MB,
};

export const CAPTION_ALLOWED: Record<MediaKind, boolean> = {
  image: true,
  video: true,
  document: true,
  audio: false,
  sticker: false,
};

const BY_EXT: Record<string, { mime: string; kinds: MediaKind[] }> = {
  '.jpg': { mime: 'image/jpeg', kinds: ['image'] },
  '.jpeg': { mime: 'image/jpeg', kinds: ['image'] },
  '.png': { mime: 'image/png', kinds: ['image'] },
  '.webp': { mime: 'image/webp', kinds: ['sticker'] },
  '.mp4': { mime: 'video/mp4', kinds: ['video'] },
  '.3gp': { mime: 'video/3gpp', kinds: ['video'] },
  '.aac': { mime: 'audio/aac', kinds: ['audio'] },
  '.m4a': { mime: 'audio/mp4', kinds: ['audio'] },
  '.mp3': { mime: 'audio/mpeg', kinds: ['audio'] },
  '.amr': { mime: 'audio/amr', kinds: ['audio'] },
  '.ogg': { mime: 'audio/ogg', kinds: ['audio'] },
  '.opus': { mime: 'audio/opus', kinds: ['audio'] },
  '.pdf': { mime: 'application/pdf', kinds: ['document'] },
  '.txt': { mime: 'text/plain', kinds: ['document'] },
  '.doc': { mime: 'application/msword', kinds: ['document'] },
  '.docx': { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', kinds: ['document'] },
  '.xls': { mime: 'application/vnd.ms-excel', kinds: ['document'] },
  '.xlsx': { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', kinds: ['document'] },
  '.ppt': { mime: 'application/vnd.ms-powerpoint', kinds: ['document'] },
  '.pptx': { mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', kinds: ['document'] },
};

export const ACCEPTED_MIME = new Set([...Object.values(BY_EXT).map((v) => v.mime), 'application/octet-stream']);

const EXT_BY_MIME = new Map<string, string>(Object.entries(BY_EXT).map(([ext, v]) => [v.mime, ext]));

export function extensionForMime(mime: string | undefined): string {
  if (!mime) return '';
  return EXT_BY_MIME.get(mime.split(';')[0]!.trim()) ?? '';
}

/** Infer kind + MIME from a file name; `undefined` when the extension is unknown. */
export function inferFromPath(file: string): { mime: string; kind: MediaKind } | undefined {
  const hit = BY_EXT[path.extname(file).toLowerCase()];
  return hit ? { mime: hit.mime, kind: hit.kinds[0]! } : undefined;
}

export function validateOutboundMedia(kind: MediaKind, mime: string, size: number, caption?: string): string | undefined {
  if (!ACCEPTED_MIME.has(mime)) return `MIME type ${mime} is not accepted by the platform.`;
  if (size === 0) return 'The file is empty.';
  if (size > SIZE_LIMIT[kind]) return `${kind} files are limited to ${formatBytes(SIZE_LIMIT[kind])}; this one is ${formatBytes(size)}.`;
  if (caption !== undefined && !CAPTION_ALLOWED[kind]) return `Captions are not available on ${kind} messages.`;
  if (caption !== undefined && caption.length > CAPTION_MAX) return `Captions are limited to ${CAPTION_MAX} characters.`;
  return undefined;
}

export function formatBytes(n: number): string {
  if (n >= MB) return `${(n / MB).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}
