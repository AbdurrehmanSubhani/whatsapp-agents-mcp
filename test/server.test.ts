import fs from 'node:fs/promises';
import path from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { attachChannel, CHANNEL_NOTIFICATION, PERMISSION_REQUEST, PERMISSION_VERDICT } from '../src/channel.js';
import { buildInstructions, createWhatsAppServer } from '../src/server.js';
import { makeHarness, type Harness } from './helpers/setup.js';

let h: Harness;
let client: Client;
afterEach(async () => {
  await client?.close();
  await h?.cleanup();
});

async function connect(opts: { channel?: boolean; permissionRelay?: boolean } = {}) {
  const server = createWhatsAppServer(h.deps, opts);
  const detach = opts.channel ? attachChannel(server, h.deps, { permissionRelay: !!opts.permissionRelay }) : () => {};
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await server.connect(st);
  client = new Client({ name: 'test', version: '0.0.0' });
  return { server, detach, ct };
}

const text = (r: { content?: unknown }) => ((r.content as { type: string; text?: string }[])[0]?.text ?? '') as string;

describe('MCP tools', () => {
  it('lists the tools with schemas, annotations and instructions', async () => {
    h = await makeHarness();
    const { ct } = await connect();
    await client.connect(ct);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'whatsapp_delete_media',
      'whatsapp_download_media',
      'whatsapp_get_updates',
      'whatsapp_mark_read',
      'whatsapp_send_media',
      'whatsapp_send_text',
    ]);
    const del = tools.find((t) => t.name === 'whatsapp_delete_media')!;
    expect(del.annotations?.destructiveHint).toBe(true);
    expect(tools.find((t) => t.name === 'whatsapp_get_updates')!.annotations?.readOnlyHint).toBe(true);
    expect(tools.every((t) => t.outputSchema)).toBe(true);
    expect(client.getInstructions()).toMatch(/whatsapp_get_updates/);
    expect(client.getServerCapabilities()?.experimental).toBeUndefined();
  });

  it('tells the agent how replies reach it in each mode', () => {
    const pull = buildInstructions(false);
    const push = buildInstructions(true);
    expect(pull).toMatch(/not pushed/);
    expect(pull).toMatch(/wait_seconds=25/);
    expect(pull).toMatch(/#receiving-messages-pull-or-push/);
    expect(push).toMatch(/<channel source=/);
    expect(push).not.toMatch(/not pushed/);
  });

  it('reads messages with a cursor, then replies to the last sender by default', async () => {
    h = await makeHarness();
    const { ct } = await connect();
    await client.connect(ct);
    h.fake.pushText('ping');

    const r1 = await client.callTool({ name: 'whatsapp_get_updates', arguments: {} });
    const out1 = r1.structuredContent as { messages: { text: string; sender_name: string; from: string }[]; next_cursor: number };
    expect(out1.messages).toMatchObject([{ text: 'ping', sender_name: 'Alex', from: h.fake.creator }]);

    const r2 = await client.callTool({ name: 'whatsapp_get_updates', arguments: { cursor: out1.next_cursor } });
    expect((r2.structuredContent as { messages: unknown[] }).messages).toHaveLength(0);

    const sent = await client.callTool({ name: 'whatsapp_send_text', arguments: { text: 'pong' } });
    expect(sent.isError).toBeFalsy();
    expect(h.fake.sent[0]).toMatchObject({ to: h.fake.creator, text: { body: 'pong' } });
  });

  it('rejects invalid input before calling the API', async () => {
    h = await makeHarness();
    const { ct } = await connect();
    await client.connect(ct);
    const r = await client.callTool({ name: 'whatsapp_send_text', arguments: { text: 'x'.repeat(4097), to: h.fake.creator } });
    expect(r.isError).toBe(true);
    const bad = await client.callTool({ name: 'whatsapp_send_text', arguments: { text: 'x', to: '12345' } });
    expect(bad.isError).toBe(true);
    expect(h.fake.sent).toHaveLength(0);
  });

  it('turns API errors into actionable tool errors', async () => {
    h = await makeHarness();
    const { ct } = await connect();
    await client.connect(ct);
    const r = await client.callTool({ name: 'whatsapp_send_text', arguments: { text: 'x', to: 'user:1' } });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/creator/);
  });

  it('defaults the recipient to the single allowlisted sender before any message arrives', async () => {
    h = await makeHarness();
    const { ct } = await connect();
    await client.connect(ct);
    const r = await client.callTool({ name: 'whatsapp_send_text', arguments: { text: 'x' } });
    expect(r.isError).toBeFalsy();
    expect(h.fake.sent[0]).toMatchObject({ to: h.fake.creator });
  });

  it('errors clearly when no recipient can be inferred', async () => {
    h = await makeHarness({ WHATSAPP_ALLOWED_SENDERS: '*' });
    const { ct } = await connect();
    await client.connect(ct);
    const r = await client.callTool({ name: 'whatsapp_send_text', arguments: { text: 'x' } });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/No recipient known/);
    expect(h.fake.sent).toHaveLength(0);
  });

  it('uploads and sends a document from an allowed directory, refusing paths outside it', async () => {
    h = await makeHarness();
    const { ct } = await connect();
    await client.connect(ct);
    const file = path.join(h.deps.config.fileRoots[0]!, 'report.pdf');
    await fs.writeFile(file, '%PDF-1.4 test');
    const r = await client.callTool({ name: 'whatsapp_send_media', arguments: { path: 'report.pdf', caption: 'Q3', to: h.fake.creator } });
    expect(r.isError).toBeFalsy();
    expect(h.fake.sent[0]).toMatchObject({ type: 'document', document: { caption: 'Q3', filename: 'report.pdf' } });

    const outside = await client.callTool({ name: 'whatsapp_send_media', arguments: { path: '/etc/hosts', kind: 'document', to: h.fake.creator } });
    expect(outside.isError).toBe(true);
    expect(text(outside)).toMatch(/outside the allowed directories/);

    const traversal = await client.callTool({ name: 'whatsapp_send_media', arguments: { path: '../state/x.pdf', to: h.fake.creator } });
    expect(traversal.isError).toBe(true);
  });

  it('refuses hidden files, symlink escapes and the state folder, even inside an allowed root', async () => {
    // Root = the whole test dir, which also contains the state folder (like a root of $HOME).
    h = await makeHarness({ WHATSAPP_FILE_ROOTS: '.' });
    const { ct } = await connect();
    await client.connect(ct);
    const root = h.deps.config.fileRoots[0]!;
    const send = (p: string) => client.callTool({ name: 'whatsapp_send_media', arguments: { path: p, kind: 'document', to: h.fake.creator } });

    await fs.writeFile(path.join(root, '.env'), 'SECRET=1');
    await fs.mkdir(path.join(root, '.ssh'));
    await fs.writeFile(path.join(root, '.ssh', 'id_rsa'), 'key');
    await fs.symlink(path.join(root, '.env'), path.join(root, 'innocent.pdf'));
    await fs.symlink('/etc/hosts', path.join(root, 'hosts.pdf'));
    await fs.writeFile(path.join(root, '..notes.pdf'), '%PDF-1.4');

    for (const p of ['.env', '.ssh/id_rsa', 'innocent.pdf']) expect(text(await send(p))).toMatch(/hidden/);
    expect(text(await send('hosts.pdf'))).toMatch(/outside the allowed directories/);
    expect(text(await send(path.relative(root, h.deps.store.file)))).toMatch(/state folder/);
    // A name that merely starts with ".." is inside the root (not a parent reference), but hidden.
    expect(text(await send('..notes.pdf'))).toMatch(/hidden/);
    expect(h.fake.sent).toHaveLength(0);
  });

  it('enforces platform media limits before uploading', async () => {
    h = await makeHarness();
    const { ct } = await connect();
    await client.connect(ct);
    await fs.writeFile(path.join(h.deps.config.fileRoots[0]!, 'voice.mp3'), 'x');
    const r = await client.callTool({ name: 'whatsapp_send_media', arguments: { path: 'voice.mp3', caption: 'nope', to: h.fake.creator } });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/Captions are not available on audio/);
    expect(h.fake.log.some((l) => l.path === '/media')).toBe(false);
  });

  it('downloads media, verifies the digest and returns images inline', async () => {
    h = await makeHarness();
    const { ct } = await connect();
    await client.connect(ct);
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    const { id } = h.fake.addMedia(png, 'image/png');
    const r = await client.callTool({ name: 'whatsapp_download_media', arguments: { media_id: id } });
    expect(r.isError).toBeFalsy();
    const out = r.structuredContent as { path: string; size_bytes: number };
    expect(out.path.startsWith(h.deps.config.downloadDir)).toBe(true);
    expect(Array.from(await fs.readFile(out.path))).toEqual(Array.from(png));
    expect((r.content as { type: string }[]).map((c) => c.type)).toEqual(['text', 'image']);
  });

  it('marks read and deletes media', async () => {
    h = await makeHarness();
    const { ct } = await connect();
    await client.connect(ct);
    expect((await client.callTool({ name: 'whatsapp_mark_read', arguments: { message_id: 'wamid.A', show_typing: true } })).isError).toBeFalsy();
    const { id } = h.fake.addMedia(new Uint8Array([1]), 'application/pdf');
    expect((await client.callTool({ name: 'whatsapp_delete_media', arguments: { media_id: id } })).isError).toBeFalsy();
    expect(h.fake.media.has(id)).toBe(false);
  });
});

describe('Claude Code channel', () => {
  it('declares the channel capability and pushes approved inbound messages', async () => {
    h = await makeHarness();
    const { ct } = await connect({ channel: true });
    const received: { content: string; meta: Record<string, string> }[] = [];
    client = new Client({ name: 'claude-code', version: '0.0.0' });
    client.setNotificationHandler(CHANNEL_NOTIFICATION, { params: z.object({ content: z.string(), meta: z.record(z.string(), z.string()) }) }, (p) => {
      received.push(p);
    });
    await client.connect(ct);
    expect(client.getServerCapabilities()?.experimental?.['claude/channel']).toEqual({});
    expect(client.getServerCapabilities()?.experimental?.['claude/channel/permission']).toBeUndefined();
    expect(client.getInstructions()).toMatch(/<channel/);

    h.fake.pushText('spam', { from: 'user:999' });
    h.fake.pushText('hello claude');
    const { id } = h.fake.addMedia(new Uint8Array([1]), 'image/jpeg');
    h.fake.pushMessage({ type: 'image', image: { id, mime_type: 'image/jpeg', caption: 'look' } });
    await h.deps.feed.pollOnce(0);
    await vi_waitFor(() => received.length === 2);

    expect(received[0]).toMatchObject({ content: 'hello claude', meta: { chat_id: h.fake.creator, type: 'text', sender_name: 'Alex' } });
    expect(received[1]!.content).toContain(`media_id=${id}`);
    expect(received[1]!.content).toContain('look');
    expect(received[1]!.meta.media_id).toBe(id);
    for (const r of received) for (const k of Object.keys(r.meta)) expect(k).toMatch(/^[A-Za-z0-9_]+$/);
  });

  it('relays permission prompts to WhatsApp and verdicts back', async () => {
    h = await makeHarness();
    const { ct } = await connect({ channel: true, permissionRelay: true });
    const verdicts: { request_id: string; behavior: string }[] = [];
    const channel: string[] = [];
    client = new Client({ name: 'claude-code', version: '0.0.0' });
    client.setNotificationHandler(PERMISSION_VERDICT, { params: z.object({ request_id: z.string(), behavior: z.string() }) }, (p) => {
      verdicts.push(p);
    });
    client.setNotificationHandler(CHANNEL_NOTIFICATION, { params: z.object({ content: z.string() }).loose() }, (p) => {
      channel.push(p.content);
    });
    await client.connect(ct);
    expect(client.getServerCapabilities()?.experimental?.['claude/channel/permission']).toEqual({});

    await client.notification({
      method: PERMISSION_REQUEST,
      params: { request_id: 'abcde', tool_name: 'Bash', description: 'Run tests', input_preview: '{"command":"npm test"}' },
    });
    await vi_waitFor(() => h.fake.sent.length === 1);
    expect((h.fake.sent[0]!.text as { body: string }).body).toContain('yes abcde');

    h.fake.pushText('yes zzzzz'); // unknown id: forwarded as a normal message
    h.fake.pushText('YES ABCDE');
    await h.deps.feed.pollOnce(0);
    await vi_waitFor(() => verdicts.length === 1 && channel.length === 1);
    expect(verdicts).toEqual([{ request_id: 'abcde', behavior: 'allow' }]);
    expect(channel).toEqual(['yes zzzzz']);
  });
});

async function vi_waitFor(cond: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 10));
  }
}
