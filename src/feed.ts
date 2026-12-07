import { EventEmitter } from 'node:events';
import { silentLogger, type Logger } from './logger.js';
import type { StateStore } from './state.js';
import type { WhatsAppClient } from './whatsapp/client.js';
import { WhatsAppApiError, WhatsAppErrorCode } from './whatsapp/errors.js';
import { Mutex } from './whatsapp/rateLimiter.js';
import type { InboundMessage, StatusUpdate } from './whatsapp/types.js';

export interface MessageEntry {
  seq: number;
  kind: 'message';
  message: InboundMessage;
  senderName: string | undefined;
}
export interface StatusEntry {
  seq: number;
  kind: 'status';
  status: StatusUpdate;
}
export type FeedEntry = MessageEntry | StatusEntry;

export interface FeedEvents {
  /** An inbound message from an approved sender. */
  message: [MessageEntry];
  /** An inbound message withheld because its sender is not approved. */
  withheld: [{ from: string; senderName: string | undefined; messageId: string }];
  error: [Error];
}

export interface UpdateFeedOptions {
  client: WhatsAppClient;
  store: StateStore;
  startFrom: 'new' | 'all';
  allowedSenders: readonly string[];
  allowAllSenders: boolean;
  logger?: Logger;
  bufferSize?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface ReadResult {
  entries: FeedEntry[];
  nextCursor: number;
  withheld: { count: number; senders: string[] };
}

/**
 * Single owner of GET /updates for one agent. The platform allows one poll at a time
 * per agent (a newer poll replaces an older one with 409), so every consumer — tools,
 * the channel bridge, HTTP sessions — reads from this feed instead of polling directly.
 */
export class UpdateFeed extends EventEmitter<FeedEvents> {
  private readonly client: WhatsAppClient;
  private readonly store: StateStore;
  private readonly opts: UpdateFeedOptions;
  private readonly log: Logger;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly buffer: FeedEntry[] = [];
  private readonly withheldLog: { seq: number; from: string }[] = [];
  private readonly bufferSize: number;
  private readonly pollLock = new Mutex();
  private loop: { controller: AbortController; done: Promise<void> } | undefined;

  constructor(opts: UpdateFeedOptions) {
    super();
    this.opts = opts;
    this.client = opts.client;
    this.store = opts.store;
    this.log = opts.logger ?? silentLogger;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.bufferSize = opts.bufferSize ?? 500;
  }

  get backgroundRunning(): boolean {
    return this.loop !== undefined;
  }

  get cursor(): number {
    return this.store.get().lastSeq;
  }

  isAllowed(from: string): boolean {
    if (!from.startsWith('user:')) return false;
    if (this.opts.allowAllSenders) return true;
    return this.opts.allowedSenders.includes(from) || this.store.get().pairedSenders.includes(from);
  }

  get hasApprovedSenders(): boolean {
    return this.opts.allowAllSenders || this.opts.allowedSenders.length > 0 || this.store.get().pairedSenders.length > 0;
  }

  /** Default recipient: the most recent approved sender (an agent can only message its creator). */
  defaultRecipient(): string | undefined {
    return this.store.get().lastSender ?? (this.opts.allowedSenders.length === 1 ? this.opts.allowedSenders[0] : undefined);
  }

  senderName(id: string): string | undefined {
    return this.store.get().contacts[id];
  }

  /** Perform one long poll and ingest the result. Returns the number of new entries. */
  pollOnce(timeoutSeconds = 25, signal?: AbortSignal): Promise<number> {
    return this.pollLock.run(async () => {
      const st = this.store.get();
      // First run: start at 0 and filter by time (startFrom=new) instead of an offset-less poll,
      // which the manual warns can miss messages if repeated.
      const offset = st.offset ?? 0;
      const res = await this.client.getUpdates({ offset, limit: 100, timeoutSeconds, ...(signal ? { signal } : {}) });
      if (!res) return 0; // 204: re-poll with the same offset

      const value = res.entry[0]?.changes[0]?.value;
      const fresh: FeedEntry[] = [];
      const withheld: { from: string; senderName: string | undefined; messageId: string }[] = [];

      await this.store.update((s) => {
        for (const c of value?.contacts ?? []) if (c.profile?.name) s.contacts[c.wa_id] = c.profile.name;

        for (const m of value?.messages ?? []) {
          if (s.seenIds.includes(m.id)) continue;
          s.seenIds.push(m.id);
          if (this.opts.startFrom === 'new' && Number(m.timestamp) < s.startedAt) continue;
          if (!this.isAllowed(m.from)) {
            withheld.push({ from: m.from, senderName: s.contacts[m.from], messageId: m.id });
            this.withheldLog.push({ seq: s.lastSeq, from: m.from });
            continue;
          }
          s.lastSender = m.from;
          fresh.push({ seq: ++s.lastSeq, kind: 'message', message: m, senderName: s.contacts[m.from] });
        }
        for (const st of value?.statuses ?? []) {
          if (this.opts.startFrom === 'new' && Number(st.timestamp) < s.startedAt) continue;
          fresh.push({ seq: ++s.lastSeq, kind: 'status', status: st });
        }
        s.offset = res.next_offset;
      });

      this.buffer.push(...fresh);
      if (this.buffer.length > this.bufferSize) this.buffer.splice(0, this.buffer.length - this.bufferSize);
      if (this.withheldLog.length > this.bufferSize) this.withheldLog.splice(0, this.withheldLog.length - this.bufferSize);

      for (const w of withheld) {
        this.log.warn('withheld message from unapproved sender', { from: w.from, name: w.senderName });
        this.emit('withheld', w);
      }
      for (const e of fresh) if (e.kind === 'message') this.emit('message', e);
      return fresh.length;
    });
  }

  /** Entries after `cursor` (exclusive). Without a cursor, returns what is buffered. */
  read(cursor: number | undefined, limit: number, includeStatuses: boolean): ReadResult {
    const after = cursor ?? 0;
    const all = this.buffer.filter((e) => e.seq > after && (includeStatuses || e.kind === 'message'));
    const entries = all.slice(0, limit);
    const last = entries.at(-1);
    const nextCursor = entries.length < all.length && last ? last.seq : Math.max(after, this.cursor);
    const held = this.withheldLog.filter((w) => w.seq >= after);
    return { entries, nextCursor, withheld: { count: held.length, senders: [...new Set(held.map((h) => h.from))] } };
  }

  /** Resolve true as soon as an entry newer than `cursor` exists, false after `ms`. */
  waitForNew(cursor: number, ms: number, signal?: AbortSignal): Promise<boolean> {
    if (this.cursor > cursor) return Promise.resolve(true);
    return new Promise((resolve) => {
      const done = (v: boolean) => {
        clearTimeout(timer);
        this.off('message', onMsg);
        signal?.removeEventListener('abort', onAbort);
        resolve(v);
      };
      const onMsg = () => done(true);
      const onAbort = () => done(false);
      const timer = setTimeout(() => done(false), ms);
      this.on('message', onMsg);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  /** Start continuous long polling until `stop()`. */
  start(): void {
    if (this.loop) return;
    const controller = new AbortController();
    const done = this.run(controller.signal);
    this.loop = { controller, done };
  }

  async stop(): Promise<void> {
    const loop = this.loop;
    if (!loop) return;
    this.loop = undefined;
    loop.controller.abort();
    await loop.done;
  }

  private async run(signal: AbortSignal): Promise<void> {
    let failures = 0;
    this.log.info('background polling started');
    while (!signal.aborted) {
      try {
        await this.pollOnce(25, signal);
        failures = 0;
      } catch (e) {
        if (signal.aborted) break;
        failures++;
        const err = e as Error;
        let wait = Math.min(60_000, 1000 * 2 ** Math.min(failures, 6));
        if (err instanceof WhatsAppApiError) {
          if (err.status === 409 || err.code === WhatsAppErrorCode.PollReplaced) wait = 30_000;
          if (err.status === 401 || (err.status === 400 && err.code === WhatsAppErrorCode.InvalidParameterOrToken)) wait = 300_000;
        }
        this.log.error('poll failed', { error: err.message, hint: err instanceof WhatsAppApiError ? err.hint : undefined, retryInMs: wait });
        if (this.listenerCount('error') > 0) this.emit('error', err);
        await Promise.race([this.sleep(wait), new Promise((r) => signal.addEventListener('abort', r, { once: true }))]);
      }
    }
    this.log.info('background polling stopped');
  }
}
