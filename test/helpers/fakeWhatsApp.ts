import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

type Entry = { kind: 'message'; m: Record<string, unknown> } | { kind: 'status'; s: Record<string, unknown> };

export interface Failure {
  method: string;
  path: RegExp;
  status: number;
  body?: unknown;
  times?: number;
}

/**
 * In-memory implementation of the WhatsApp Agent Platform API v1, faithful to the manual:
 * offsets index a single per-agent sequence of messages + statuses, 204 on an empty poll,
 * media metadata returning a url that must be fetched with the same token.
 */
export class FakeWhatsApp {
  readonly token = 'test-token';
  readonly creator = 'user:50972923564215';
  baseUrl = 'https://api.whatsapp.test/agent/v1';
  readonly log: { method: string; path: string; body?: unknown }[] = [];
  readonly sent: Record<string, unknown>[] = [];
  readonly statusCalls: Record<string, unknown>[] = [];
  readonly media = new Map<string, { bytes: Uint8Array; mime: string; filename?: string }>();
  readonly polls: (number | undefined)[] = [];
  private readonly entries: Entry[] = [];
  private readonly failures: Failure[] = [];
  private readonly waiters = new Set<() => void>();
  private seq = 0;
  contacts: Record<string, string> = { 'user:50972923564215': 'Alex' };
  /** Seconds the fake holds an empty poll open (the real API holds up to `timeout`). */
  emptyPollHoldMs = 0;

  pushText(body: string, opts: { from?: string; timestamp?: number; context?: { id: string; from: string } } = {}): string {
    return this.pushMessage({ type: 'text', text: { body } }, opts);
  }

  pushMessage(payload: Record<string, unknown>, opts: { from?: string; timestamp?: number; context?: { id: string; from: string } } = {}): string {
    const id = `wamid.IN${++this.seq}`;
    this.entries.push({
      kind: 'message',
      m: {
        from: opts.from ?? this.creator,
        id,
        timestamp: String(opts.timestamp ?? Math.floor(Date.now() / 1000)),
        ...(opts.context ? { context: opts.context } : {}),
        ...payload,
      },
    });
    for (const w of this.waiters) w();
    return id;
  }

  pushStatus(messageId: string, status: 'delivered' | 'read'): void {
    this.entries.push({ kind: 'status', s: { id: messageId, status, recipient_id: this.creator, timestamp: String(Math.floor(Date.now() / 1000)) } });
    for (const w of this.waiters) w();
  }

  addMedia(bytes: Uint8Array, mime: string, filename?: string): { id: string; sha256: string } {
    const id = `media-${++this.seq}`;
    this.media.set(id, { bytes, mime, ...(filename ? { filename } : {}) });
    return { id, sha256: createHash('sha256').update(bytes).digest('base64') };
  }

  fail(f: Failure): void {
    this.failures.push({ times: 1, ...f });
  }

  readonly fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const req = input instanceof Request ? input : new Request(input, init);
    const url = new URL(req.url);
    const method = req.method;
    const path = url.pathname.replace(/^\/agent\/v1/, '');

    if (req.headers.get('authorization') === null) return json(401, err(190, 'Missing auth'));
    if (req.headers.get('authorization') !== `Bearer ${this.token}`) return json(400, err(100, 'Invalid OAuth access token'));

    let body: unknown;
    if (method === 'POST' && req.headers.get('content-type')?.includes('application/json')) body = await req.json();
    this.log.push({ method, path, ...(body ? { body } : {}) });

    const failure = this.failures.find((f) => f.method === method && f.path.test(path) && (f.times ?? 1) > 0);
    if (failure) {
      failure.times = (failure.times ?? 1) - 1;
      return json(failure.status, failure.body ?? {});
    }

    if (method === 'GET' && path === '/updates') {
      const offsetParam = url.searchParams.get('offset');
      const offset = offsetParam === null ? this.entries.length : Math.max(0, Number(offsetParam));
      this.polls.push(offsetParam === null ? undefined : offset);
      if (offset >= this.entries.length && this.emptyPollHoldMs > 0) {
        await new Promise<void>((resolve) => {
          const done = () => {
            this.waiters.delete(done);
            clearTimeout(t);
            resolve();
          };
          const t = setTimeout(done, this.emptyPollHoldMs);
          this.waiters.add(done);
          req.signal.addEventListener('abort', done, { once: true });
        });
      }
      const slice = this.entries.slice(offset, offset + Number(url.searchParams.get('limit') ?? 50));
      if (slice.length === 0) return new Response(null, { status: 204 });
      const messages = slice.flatMap((e) => (e.kind === 'message' ? [e.m] : []));
      const senders = [...new Set(messages.map((m) => m.from as string))];
      return json(200, {
        object: 'whatsapp_agent_platform',
        entry: [
          {
            id: '123456789',
            changes: [
              {
                field: 'messages',
                value: {
                  messaging_product: 'whatsapp',
                  contacts: senders.map((s) => ({ wa_id: s, ...(this.contacts[s] ? { profile: { name: this.contacts[s] } } : {}) })),
                  messages,
                  statuses: slice.flatMap((e) => (e.kind === 'status' ? [e.s] : [])),
                },
              },
            ],
          },
        ],
        next_offset: offset + slice.length,
      });
    }

    if (method === 'POST' && path === '/messages') {
      const b = body as Record<string, unknown>;
      if (b.messaging_product !== 'whatsapp' || typeof b.to !== 'string' || typeof b.type !== 'string' || !b[b.type])
        return json(400, err(131009, 'Missing or malformed required fields'));
      if (!/^user:\d+$/.test(b.to)) return json(400, err(131009, 'Invalid participant format'));
      if (b.to !== this.creator) return json(403, err(131005, 'Recipient is not the agent creator'));
      const id = `wamid.OUT${++this.seq}`;
      this.sent.push(b);
      return json(200, { messaging_product: 'whatsapp', contacts: [{ input: b.to, wa_id: b.to }], messages: [{ id }] });
    }

    if (method === 'POST' && path === '/statuses') {
      this.statusCalls.push(body as Record<string, unknown>);
      return json(200, { success: true });
    }

    if (method === 'POST' && path === '/media') {
      const form = await req.formData();
      const file = form.get('file');
      if (form.get('messaging_product') !== 'whatsapp' || !(file instanceof Blob)) return json(400, err(131009, 'missing fields'));
      const id = `upload-${++this.seq}`;
      const name = (file as File).name;
      this.media.set(id, { bytes: new Uint8Array(await file.arrayBuffer()), mime: String(form.get('type') ?? file.type), ...(name ? { filename: name } : {}) });
      this.log.push({ method, path, body: { type: form.get('type'), filename: name } });
      return json(200, { id });
    }

    const mediaMatch = /^\/media\/([^/]+)$/.exec(path);
    if (mediaMatch) {
      const id = decodeURIComponent(mediaMatch[1]!);
      const m = this.media.get(id);
      if (!m) return json(400, err(100, 'Unknown media id'));
      if (method === 'DELETE') {
        this.media.delete(id);
        return json(200, { success: true });
      }
      return json(200, {
        url: new URL(`/lookaside/${encodeURIComponent(id)}/content`, this.baseUrl).href,
        mime_type: m.mime,
        sha256: createHash('sha256').update(m.bytes).digest('hex'),
        file_size: m.bytes.byteLength,
        id,
        messaging_product: 'whatsapp',
      });
    }

    const contentMatch = /^\/lookaside\/([^/]+)\/content$/.exec(url.pathname);
    if (contentMatch && method === 'GET') {
      const m = this.media.get(decodeURIComponent(contentMatch[1]!));
      if (!m) return json(404, err(100, 'Unknown media'));
      return new Response(m.bytes as Uint8Array<ArrayBuffer>, { status: 200, headers: { 'content-type': m.mime } });
    }

    return json(404, err(100, `No route ${method} ${path}`));
  };

  /** Serve this fake over real HTTP (for subprocess tests). */
  async listen(): Promise<{ url: string; close: () => Promise<void> }> {
    const server: Server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
      const r = await this.fetch(`http://${req.headers.host}${req.url}`, { method: req.method!, headers, ...(body ? { body } : {}) });
      res.writeHead(r.status, Object.fromEntries(r.headers));
      res.end(Buffer.from(await r.arrayBuffer()));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    this.baseUrl = `http://127.0.0.1:${port}/agent/v1`;
    return {
      url: this.baseUrl,
      close: () =>
        new Promise((r) => {
          server.closeAllConnections();
          server.close(() => r());
        }),
    };
  }
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function err(code: number, message: string, details?: string) {
  return {
    error: {
      message: `(#${code}) ${message}`,
      type: 'OAuthException',
      code,
      ...(details ? { error_data: { messaging_product: 'whatsapp', details } } : {}),
      fbtrace_id: 'AWtrace',
    },
  };
}
