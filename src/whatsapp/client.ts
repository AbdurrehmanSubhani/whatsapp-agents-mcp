import type { z } from 'zod';
import { silentLogger, type Logger } from '../logger.js';
import { insecureUrlReason } from '../net.js';
import { WhatsAppApiError, WhatsAppErrorCode } from './errors.js';
import { Mutex, RollingWindowLimiter } from './rateLimiter.js';
import {
  MediaMetadata,
  SendResponse,
  SuccessResponse,
  UpdatesResponse,
  UploadResponse,
  type OutboundMessage,
} from './types.js';

export interface WhatsAppClientOptions {
  token: string;
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
  logger?: Logger;
  /** Override sleeping (tests). */
  sleep?: (ms: number) => Promise<void>;
  /** Max automatic retries for retryable failures. */
  maxRetries?: number;
}

export interface GetUpdatesParams {
  offset?: number;
  limit?: number;
  timeoutSeconds?: number;
  signal?: AbortSignal;
}

type Endpoint = 'POST /messages' | 'GET /updates' | 'POST /statuses' | 'POST /media' | 'GET /media' | 'DELETE /media' | 'GET media url';

const MEDIA_HOST = /(^|\.)(fbsbx|whatsapp)\.com$/;

/**
 * Typed client for https://api.whatsapp.com/agent/v1.
 *
 * Retry policy follows the manual: sends are retried only on 429 and on 503 with
 * error.code 131016 (definitely not sent). A 500, reset or read timeout leaves delivery
 * unknown, so sends are never retried automatically in that case.
 */
export class WhatsAppClient {
  readonly baseUrl: string;
  private readonly token: string;
  private readonly fetchImpl: typeof globalThis.fetch;
  private readonly log: Logger;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly maxRetries: number;

  // Per-agent, per-method rolling windows (manual section 6).
  private readonly limits = {
    messages: new RollingWindowLimiter(12),
    statuses: new RollingWindowLimiter(12),
    updates: new RollingWindowLimiter(15),
    mediaPost: new RollingWindowLimiter(12),
    mediaGet: new RollingWindowLimiter(12),
    mediaDelete: new RollingWindowLimiter(12),
  };
  /** "Do not issue concurrent sends to the same recipient." The agent has one recipient, so serialize all. */
  private readonly sendLock = new Mutex();

  constructor(opts: WhatsAppClientOptions) {
    if (!opts.token) throw new Error('WhatsApp API token is required');
    this.token = opts.token;
    this.baseUrl = (opts.baseUrl ?? 'https://api.whatsapp.com/agent/v1').replace(/\/+$/, '');
    const insecure = insecureUrlReason(this.baseUrl);
    if (insecure) throw new Error(`WhatsApp API base URL ${insecure}`);
    this.fetchImpl = opts.fetch ?? globalThis.fetch.bind(globalThis);
    this.log = opts.logger ?? silentLogger;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.maxRetries = opts.maxRetries ?? 4;
  }

  // ---------- messages ----------

  sendMessage(msg: OutboundMessage, signal?: AbortSignal): Promise<{ messageId: string; to: string }> {
    const body: Record<string, unknown> = { messaging_product: 'whatsapp', to: msg.to, type: msg.type };
    if (msg.type === 'text') body.text = msg.text;
    else body[msg.type] = msg.media;
    if (msg.context) body.context = msg.context;

    return this.sendLock.run(async () => {
      const res = await this.call('POST /messages', SendResponse, {
        path: '/messages',
        method: 'POST',
        json: body,
        limiter: this.limits.messages,
        timeoutMs: 60_000, // "configure the client read timeout significantly higher than … sending"
        retryable: (e) => e.status === 429 || (e.status === 503 && e.code === WhatsAppErrorCode.NotAcceptedForDelivery),
        signal,
      });
      return { messageId: res.messages[0]!.id, to: res.contacts[0]?.wa_id ?? msg.to };
    });
  }

  // ---------- updates ----------

  /** One long poll. Returns `null` on 204 (timeout elapsed with nothing to deliver). */
  async getUpdates(p: GetUpdatesParams = {}): Promise<UpdatesResponse | null> {
    const q = new URLSearchParams();
    if (p.offset !== undefined) q.set('offset', String(p.offset));
    q.set('limit', String(p.limit ?? 50));
    q.set('timeout', String(p.timeoutSeconds ?? 15));
    const timeout = Math.min(Math.max(p.timeoutSeconds ?? 15, 0), 25);
    return this.call('GET /updates', UpdatesResponse, {
      path: `/updates?${q}`,
      method: 'GET',
      limiter: this.limits.updates,
      timeoutMs: (timeout + 20) * 1000,
      allowNoContent: true,
      retryable: (e) => e.status === 429 || e.status >= 500,
      signal: p.signal,
    });
  }

  // ---------- statuses ----------

  async markRead(messageId: string, showTyping = false, signal?: AbortSignal): Promise<void> {
    await this.call('POST /statuses', SuccessResponse, {
      path: '/statuses',
      method: 'POST',
      json: {
        messaging_product: 'whatsapp',
        status: 'read',
        message_id: messageId,
        ...(showTyping ? { typing_indicator: { type: 'text' } } : {}),
      },
      limiter: this.limits.statuses,
      retryable: (e) => e.status === 429 || e.status >= 500,
      signal,
    });
  }

  // ---------- media ----------

  async uploadMedia(bytes: Uint8Array, mimeType: string, filename: string, signal?: AbortSignal): Promise<string> {
    const res = await this.call('POST /media', UploadResponse, {
      path: '/media',
      method: 'POST',
      form: () => {
        const form = new FormData();
        form.set('messaging_product', 'whatsapp');
        form.set('type', mimeType);
        form.set('file', new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mimeType }), filename);
        return form;
      },
      limiter: this.limits.mediaPost,
      timeoutMs: 120_000,
      retryable: (e) => e.status === 429 || e.status >= 500,
      signal,
    });
    return res.id;
  }

  getMedia(mediaId: string, signal?: AbortSignal): Promise<MediaMetadata> {
    return this.call('GET /media', MediaMetadata, {
      path: `/media/${encodeURIComponent(mediaId)}`,
      method: 'GET',
      limiter: this.limits.mediaGet,
      retryable: (e) => e.status === 429 || e.status >= 500,
      signal,
    });
  }

  async deleteMedia(mediaId: string, signal?: AbortSignal): Promise<void> {
    await this.call('DELETE /media', SuccessResponse, {
      path: `/media/${encodeURIComponent(mediaId)}`,
      method: 'DELETE',
      limiter: this.limits.mediaDelete,
      retryable: (e) => e.status === 429 || e.status >= 500,
      signal,
    });
  }

  /**
   * Download the bytes behind a media `url`. The token is only ever sent to the API's own origin
   * (same scheme, host and port) or over https to a platform media host.
   */
  async downloadMediaUrl(url: string, signal?: AbortSignal): Promise<Uint8Array> {
    const u = new URL(url);
    const trusted = u.origin === new URL(this.baseUrl).origin || (u.protocol === 'https:' && MEDIA_HOST.test(u.hostname));
    if (!trusted) throw new WhatsAppApiError({ status: 0, message: `Refusing to send the API token to untrusted media host ${u.protocol}//${u.host}` });

    const res = await this.raw('GET media url', url, { method: 'GET' }, 120_000, signal);
    if (!res.ok) throw WhatsAppApiError.fromResponse(res.status, await safeJson(res), 'GET media url');
    return new Uint8Array(await res.arrayBuffer());
  }

  // ---------- plumbing ----------

  private async call<S extends z.ZodType>(
    endpoint: Endpoint,
    schema: S,
    o: {
      path: string;
      method: string;
      json?: unknown;
      form?: () => FormData;
      limiter: RollingWindowLimiter;
      timeoutMs?: number;
      retryable: (e: WhatsAppApiError) => boolean;
      allowNoContent?: boolean;
      signal?: AbortSignal | undefined;
    },
  ): Promise<z.infer<S>> {
    for (let attempt = 0; ; attempt++) {
      await o.limiter.acquire(o.signal);
      const init: RequestInit = { method: o.method };
      if (o.json !== undefined) {
        init.body = JSON.stringify(o.json);
        init.headers = { 'Content-Type': 'application/json' };
      } else if (o.form) {
        init.body = o.form();
      }

      let res: Response;
      try {
        res = await this.raw(endpoint, this.baseUrl + o.path, init, o.timeoutMs ?? 30_000, o.signal);
      } catch (cause) {
        if (o.signal?.aborted) throw cause;
        const err = new WhatsAppApiError({
          status: 0,
          message: `${endpoint} failed: ${(cause as Error).message}`,
          deliveryUnknown: endpoint === 'POST /messages',
          cause,
        });
        // A lost send is never retried; idempotent reads are.
        if (endpoint !== 'POST /messages' && attempt < this.maxRetries) {
          await this.backoff(endpoint, attempt, err);
          continue;
        }
        throw err;
      }

      if (res.status === 204 && o.allowNoContent) return null as z.infer<S>;
      const body = await safeJson(res);
      if (res.ok) {
        const parsed = schema.safeParse(body);
        if (!parsed.success) {
          throw new WhatsAppApiError({ status: res.status, message: `${endpoint}: unexpected response shape: ${parsed.error.message}` });
        }
        return parsed.data;
      }

      const err = WhatsAppApiError.fromResponse(res.status, body, endpoint);
      if (res.status === 429) o.limiter.penalize(backoffMs(attempt));
      if (o.retryable(err) && attempt < this.maxRetries) {
        await this.backoff(endpoint, attempt, err);
        continue;
      }
      throw err;
    }
  }

  private async raw(endpoint: Endpoint, url: string, init: RequestInit, timeoutMs: number, signal?: AbortSignal): Promise<Response> {
    const timeout = AbortSignal.timeout(timeoutMs);
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${this.token}`);
    this.log.debug('whatsapp request', { endpoint });
    return this.fetchImpl(url, { ...init, headers, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  }

  private async backoff(endpoint: Endpoint, attempt: number, err: WhatsAppApiError): Promise<void> {
    const ms = backoffMs(attempt);
    this.log.warn('whatsapp retry', { endpoint, attempt: attempt + 1, status: err.status, code: err.code, waitMs: ms });
    await this.sleep(ms);
  }
}

/** Exponential backoff with full jitter, 1s → 30s. */
function backoffMs(attempt: number): number {
  const cap = Math.min(30_000, 1000 * 2 ** attempt);
  return Math.round(cap / 2 + Math.random() * (cap / 2));
}

async function safeJson(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text.slice(0, 500) };
  }
}
