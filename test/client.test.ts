import { describe, expect, it } from 'vitest';
import { WhatsAppClient } from '../src/whatsapp/client.js';
import { WhatsAppApiError } from '../src/whatsapp/errors.js';
import { FakeWhatsApp } from './helpers/fakeWhatsApp.js';

const make = (fake = new FakeWhatsApp()) => ({
  fake,
  client: new WhatsAppClient({ token: fake.token, baseUrl: fake.baseUrl, fetch: fake.fetch, sleep: async () => {} }),
});

describe('WhatsAppClient', () => {
  it('sends a text message with the documented body', async () => {
    const { fake, client } = make();
    const r = await client.sendMessage({ to: fake.creator, type: 'text', text: { body: 'hi', preview_url: true } });
    expect(r.messageId).toMatch(/^wamid\./);
    expect(fake.sent[0]).toEqual({ messaging_product: 'whatsapp', to: fake.creator, type: 'text', text: { body: 'hi', preview_url: true } });
  });

  it('retries a send on 429 and on 503/131016', async () => {
    const { fake, client } = make();
    fake.fail({ method: 'POST', path: /^\/messages$/, status: 429, body: { error: { code: 130429, message: 'rate' } } });
    fake.fail({ method: 'POST', path: /^\/messages$/, status: 503, body: { error: { code: 131016, message: 'not accepted' } } });
    await client.sendMessage({ to: fake.creator, type: 'text', text: { body: 'x' } });
    expect(fake.sent).toHaveLength(1);
    expect(fake.log.filter((l) => l.path === '/messages')).toHaveLength(3);
  });

  it('never retries a send after a 500 (delivery unknown)', async () => {
    const { fake, client } = make();
    fake.fail({ method: 'POST', path: /^\/messages$/, status: 500, body: { error: { code: 2, message: 'boom' } } });
    const err = await client.sendMessage({ to: fake.creator, type: 'text', text: { body: 'x' } }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WhatsAppApiError);
    expect((err as WhatsAppApiError).deliveryUnknown).toBe(true);
    expect(fake.log.filter((l) => l.path === '/messages')).toHaveLength(1);
  });

  it('maps 403 to an actionable hint', async () => {
    const { client } = make();
    const err = (await client.sendMessage({ to: 'user:1', type: 'text', text: { body: 'x' } }).catch((e: unknown) => e)) as WhatsAppApiError;
    expect(err.status).toBe(403);
    expect(err.code).toBe(131005);
    expect(err.hint).toMatch(/creator/);
  });

  it('reports an invalid token', async () => {
    const fake = new FakeWhatsApp();
    const client = new WhatsAppClient({ token: 'wrong', baseUrl: fake.baseUrl, fetch: fake.fetch, sleep: async () => {} });
    const err = (await client.getUpdates({ offset: 0, timeoutSeconds: 0 }).catch((e: unknown) => e)) as WhatsAppApiError;
    expect(err.status).toBe(400);
    expect(err.hint).toMatch(/token/i);
  });

  it('returns null on 204 and parses updates', async () => {
    const { fake, client } = make();
    expect(await client.getUpdates({ offset: 0, timeoutSeconds: 0 })).toBeNull();
    fake.pushText('hello');
    const r = await client.getUpdates({ offset: 0, timeoutSeconds: 0 });
    expect(r?.next_offset).toBe(1);
    expect(r?.entry[0]?.changes[0]?.value.messages[0]?.text?.body).toBe('hello');
  });

  it('marks read with a typing indicator', async () => {
    const { fake, client } = make();
    await client.markRead('wamid.X', true);
    expect(fake.statusCalls[0]).toEqual({ messaging_product: 'whatsapp', status: 'read', message_id: 'wamid.X', typing_indicator: { type: 'text' } });
  });

  it('uploads, fetches and deletes media', async () => {
    const { fake, client } = make();
    const id = await client.uploadMedia(new Uint8Array([1, 2, 3]), 'application/pdf', 'a.pdf');
    expect(fake.media.get(id)?.mime).toBe('application/pdf');
    const meta = await client.getMedia(id);
    expect(meta.file_size).toBe(3);
    expect(Array.from(await client.downloadMediaUrl(meta.url))).toEqual([1, 2, 3]);
    await client.deleteMedia(id);
    expect(fake.media.has(id)).toBe(false);
  });

  it('a rate-limit wait is cut short by abort (fast shutdown)', async () => {
    const { RollingWindowLimiter } = await import('../src/whatsapp/rateLimiter.js');
    const limiter = new RollingWindowLimiter(1, 60_000);
    await limiter.acquire();
    const ac = new AbortController();
    const waiting = limiter.acquire(ac.signal);
    setTimeout(() => ac.abort(new Error('stop')), 20);
    const started = Date.now();
    await expect(waiting).rejects.toThrow('stop');
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('refuses to send the token to an unrecognised media host', async () => {
    const { client } = make();
    await expect(client.downloadMediaUrl('https://evil.example.com/x')).rejects.toThrow(/untrusted media host/);
  });

  it('never sends the token over plain http, even to the API host', async () => {
    const { fake, client } = make();
    const host = new URL(fake.baseUrl).host;
    await expect(client.downloadMediaUrl(`http://${host}/lookaside/x/content`)).rejects.toThrow(/untrusted media host/);
    await expect(client.downloadMediaUrl('http://lookaside.fbsbx.com/x')).rejects.toThrow(/untrusted media host/);
    expect(fake.log).toHaveLength(0);
  });

  it('requires an https base URL except on loopback', () => {
    expect(() => new WhatsAppClient({ token: 't', baseUrl: 'http://api.whatsapp.com/agent/v1' })).toThrow(/https/);
    expect(() => new WhatsAppClient({ token: 't', baseUrl: 'http://127.0.0.1:8080/agent/v1' })).not.toThrow();
    expect(() => new WhatsAppClient({ token: 't', baseUrl: 'http://localhost:8080/agent/v1' })).not.toThrow();
  });
});
