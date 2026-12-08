import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it } from 'vitest';
import { ConfigError } from '../src/config.js';
import { startHttp, type RunningHttp } from '../src/transports/http.js';
import { makeHarness, type Harness } from './helpers/setup.js';

let h: Harness;
let http: RunningHttp | undefined;
const clients: Client[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) await c.close().catch(() => {});
  await http?.close();
  http = undefined;
  await h?.cleanup();
});

/** The token a loopback server generated for itself, if it did. */
const generatedToken = () => (http?.tokenFile ? readFileSync(http.tokenFile, 'utf8').trim() : undefined);

async function connect(mode: 'legacy' | 'auto', headers?: Record<string, string>) {
  const client = new Client({ name: 'http-test', version: '0.0.0' }, { versionNegotiation: { mode } });
  clients.push(client);
  const token = generatedToken();
  const h = headers ?? (token ? { Authorization: `Bearer ${token}` } : undefined);
  await client.connect(new StreamableHTTPClientTransport(new URL(http!.url), h ? { requestInit: { headers: h } } : {}));
  return client;
}

describe('Streamable HTTP transport', () => {
  it.each(['legacy', 'auto'] as const)('serves a %s-negotiating client', async (mode) => {
    h = await makeHarness();
    http = await startHttp(h.deps, { host: '127.0.0.1', port: 0, backgroundPoll: false });
    const client = await connect(mode);
    expect(client.getProtocolEra()).toBe(mode === 'auto' ? 'modern' : 'legacy');

    const { tools } = await client.listTools();
    expect(tools).toHaveLength(6);

    h.fake.pushText('over http');
    const r = await client.callTool({ name: 'whatsapp_get_updates', arguments: {} });
    expect((r.structuredContent as { messages: { text: string }[] }).messages[0]?.text).toBe('over http');
  });

  it('shares one feed across stateless requests (cursor survives)', async () => {
    h = await makeHarness();
    http = await startHttp(h.deps, { host: '127.0.0.1', port: 0, backgroundPoll: true });
    const a = await connect('auto');
    const b = await connect('legacy');
    h.fake.pushText('one');
    const r1 = await a.callTool({ name: 'whatsapp_get_updates', arguments: { wait_seconds: 5 } });
    const c1 = (r1.structuredContent as { next_cursor: number }).next_cursor;
    const r2 = await b.callTool({ name: 'whatsapp_get_updates', arguments: { cursor: c1 } });
    expect((r2.structuredContent as { messages: unknown[] }).messages).toHaveLength(0);
    // Only the background loop polled the platform: no competing (409-prone) polls.
    expect(h.deps.feed.backgroundRunning).toBe(true);
  });

  it('rejects foreign Host and Origin headers (DNS rebinding protection)', async () => {
    h = await makeHarness();
    http = await startHttp(h.deps, { host: '127.0.0.1', port: 0, backgroundPoll: false });
    const port = new URL(http.url).port;
    const { request } = await import('node:http');
    const status = (headers: Record<string, string>) =>
      new Promise<number>((resolve, reject) => {
        const req = request({ host: '127.0.0.1', port, path: '/mcp', method: 'POST', headers: { 'content-type': 'application/json', ...headers } }, (res) => {
          res.resume();
          resolve(res.statusCode!);
        });
        req.on('error', reject);
        req.end('{}');
      });
    expect(await status({ host: 'evil.example.com' })).toBe(403);
    expect(await status({ origin: 'https://evil.example.com' })).toBe(403);
  });

  it('serves /healthz and 404s unknown paths', async () => {
    h = await makeHarness();
    http = await startHttp(h.deps, { host: '127.0.0.1', port: 0, backgroundPoll: false });
    const base = new URL(http.url);
    expect(await (await fetch(new URL('/healthz', base))).json()).toMatchObject({ status: 'ok' });
    expect((await fetch(new URL('/nope', base))).status).toBe(404);
  });

  it('requires the bearer token when one is configured', async () => {
    h = await makeHarness({ MCP_HTTP_BEARER_TOKEN: 'correct-horse-battery-staple' });
    http = await startHttp(h.deps, { host: '127.0.0.1', port: 0, backgroundPoll: false });
    const res = await fetch(http.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toMatch(/^Bearer/);
    await expect(connect('legacy', { Authorization: 'Bearer wrong-token-wrong-token' })).rejects.toThrow();
    const ok = await connect('auto', { Authorization: 'Bearer correct-horse-battery-staple' });
    expect((await ok.listTools()).tools.length).toBe(6);
  });

  it('refuses to listen on a non-loopback interface without auth and allowed hosts', async () => {
    h = await makeHarness();
    await expect(startHttp(h.deps, { host: '0.0.0.0', port: 0, backgroundPoll: false })).rejects.toBeInstanceOf(ConfigError);
  });

  it('requires a generated token on loopback when none is configured, and keeps it across restarts', async () => {
    h = await makeHarness();
    http = await startHttp(h.deps, { host: '127.0.0.1', port: 0, backgroundPoll: false });
    const file = http.tokenFile!;
    expect(file).toBe(path.join(h.deps.config.stateDir, 'http-token'));
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const token = generatedToken()!;
    expect(token).toMatch(/^[0-9a-f]{64}$/);

    const anonymous = await fetch(http.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(anonymous.status).toBe(401);
    expect((await (await connect('auto')).listTools()).tools).toHaveLength(6);

    await http.close();
    http = await startHttp(h.deps, { host: '127.0.0.1', port: 0, backgroundPoll: false });
    expect(generatedToken()).toBe(token);
  });

  it('serves loopback without auth only when MCP_HTTP_NO_AUTH is set, and never beyond loopback', async () => {
    h = await makeHarness({ MCP_HTTP_NO_AUTH: '1' });
    await expect(
      startHttp(h.deps, { host: '0.0.0.0', port: 0, backgroundPoll: false }),
    ).rejects.toThrow(/MCP_HTTP_NO_AUTH/);
    http = await startHttp(h.deps, { host: '127.0.0.1', port: 0, backgroundPoll: false });
    expect(http.tokenFile).toBeUndefined();
    expect((await (await connect('auto')).listTools()).tools).toHaveLength(6);
  });
});
