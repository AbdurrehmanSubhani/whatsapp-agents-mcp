import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { FakeWhatsApp } from './helpers/fakeWhatsApp.js';

/** Runs the built binary (`npm run build` first) as a real subprocess over stdio. */
const CLI = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const suite = existsSync(CLI) ? describe : describe.skip;

let fake: FakeWhatsApp;
let api: { url: string; close: () => Promise<void> };
let dir: string;
let client: Client | undefined;

beforeEach(async () => {
  fake = new FakeWhatsApp();
  fake.emptyPollHoldMs = 300;
  api = await fake.listen();
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-mcp-e2e-'));
});
afterEach(async () => {
  await client?.close().catch(() => {});
  client = undefined;
  await api.close();
  await fs.rm(dir, { recursive: true, force: true });
});

const env = (extra: Record<string, string> = {}) => ({
  ...getDefaultEnvironment(),
  WHATSAPP_API_TOKEN: fake.token,
  WHATSAPP_API_BASE_URL: api.url,
  WHATSAPP_STATE_DIR: path.join(dir, 'state'),
  WHATSAPP_FILE_ROOTS: dir,
  WHATSAPP_ALLOWED_SENDERS: fake.creator,
  WHATSAPP_LOG_LEVEL: 'error',
  WHATSAPP_DISABLE_KEYCHAIN: '1',
  ...extra,
});

async function start(args: string[], mode: 'legacy' | 'auto', onChannel?: (p: { content: string; meta: Record<string, string> }) => void) {
  client = new Client({ name: 'e2e', version: '0.0.0' }, { versionNegotiation: { mode } });
  if (onChannel) {
    client.setNotificationHandler(
      'notifications/claude/channel',
      { params: z.object({ content: z.string(), meta: z.record(z.string(), z.string()) }) },
      onChannel,
    );
  }
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [CLI, ...args], env: env(), stderr: 'pipe' }));
  return client;
}

suite('stdio binary', () => {
  it.each(['legacy', 'auto'] as const)('serves tools to a %s-negotiating client', async (mode) => {
    const c = await start([], mode);
    expect(c.getProtocolEra()).toBe(mode === 'auto' ? 'modern' : 'legacy');
    expect((await c.listTools()).tools).toHaveLength(6);
    fake.pushText('via stdio');
    const r = await c.callTool({ name: 'whatsapp_get_updates', arguments: { wait_seconds: 2 } });
    expect((r.structuredContent as { messages: { text: string }[] }).messages[0]?.text).toBe('via stdio');
    const s = await c.callTool({ name: 'whatsapp_send_text', arguments: { text: 'reply' } });
    expect(s.isError).toBeFalsy();
    expect(fake.sent[0]).toMatchObject({ to: fake.creator, text: { body: 'reply' } });
  });

  it.each(['legacy', 'auto'] as const)('channel mode lands on the 2025 handshake and pushes messages (%s client)', async (mode) => {
    const got: { content: string; meta: Record<string, string> }[] = [];
    const c = await start(['--channel'], mode, (p) => got.push(p));
    // Claude Code only registers channels on the legacy handshake, even when it probes for 2026-07-28.
    expect(c.getProtocolEra()).toBe('legacy');
    expect(c.getServerCapabilities()?.experimental?.['claude/channel']).toEqual({});

    fake.pushText('hello from my phone');
    const end = Date.now() + 8000;
    while (got.length === 0 && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
    expect(got[0]).toMatchObject({ content: 'hello from my phone', meta: { chat_id: fake.creator, sender_name: 'Alex' } });
  });

  it('prints help and exits 0', () => {
    const r = spawnSync(process.execPath, [CLI, '--help'], { encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/Usage:/);
  });

  it('exits 2 with a clear message when the token is missing', () => {
    const r = spawnSync(process.execPath, [CLI], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '', WHATSAPP_STATE_DIR: dir, WHATSAPP_DISABLE_KEYCHAIN: '1' } });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/WHATSAPP_API_TOKEN is required/);
    expect(r.stdout).toBe(''); // stdout is reserved for JSON-RPC
  });

  it('explains itself when a person runs it in a terminal', () => {
    // Give the server a real pseudo-terminal as stdin, read its output briefly, then stop it.
    const py = [
      'import os, sys, time, select, signal',
      'pid, fd = os.forkpty()',
      'if pid == 0: os.execv(sys.argv[1], sys.argv[1:])',
      'out = b""; end = time.time() + 3',
      'while time.time() < end and b"Ctrl+C" not in out:',
      '    r, _, _ = select.select([fd], [], [], 0.2)',
      '    if r:',
      '        try: out += os.read(fd, 4096)',
      '        except OSError: break',
      'os.kill(pid, signal.SIGINT)',
      'sys.stdout.write(out.decode(errors="replace"))',
    ].join('\n');
    const r = spawnSync('python3', ['-I', '-c', py, process.execPath, CLI, 'stdio'], { encoding: 'utf8', env: env() });
    if (r.error) return; // python3 unavailable: nothing to check here
    expect(r.stdout).toMatch(/is an MCP server/);
    expect(r.stdout).toMatch(/waiting for a client/);
    expect(r.stdout).toMatch(/inspector -e WHATSAPP_API_TOKEN=/);
  });

  it('stays silent on stdout and stderr hints when launched by a client (piped)', () => {
    const r = spawnSync(process.execPath, [CLI], { encoding: 'utf8', env: env(), input: '', timeout: 5000 });
    expect(r.stdout).toBe('');
    expect(r.stderr).not.toMatch(/is an MCP server/);
  });

  it('rejects --channel with http', () => {
    const r = spawnSync(process.execPath, [CLI, 'http', '--channel'], { encoding: 'utf8', env: env() });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/only supported with the stdio transport/);
  });
});
