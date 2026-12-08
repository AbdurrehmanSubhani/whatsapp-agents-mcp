import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeWhatsApp } from './helpers/fakeWhatsApp.js';
import { runAsync, runInPty } from './helpers/pty.js';

/** Runs the built binary (`npm run build` first) against a throwaway HOME. */
const CLI = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const suite = existsSync(CLI) ? describe : describe.skip;

let fake: FakeWhatsApp;
let api: { url: string; close: () => Promise<void> };
let home: string;
let bin: string;

beforeEach(async () => {
  fake = new FakeWhatsApp();
  api = await fake.listen();
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-setup-home-'));
  // PATH holds only `node`, so real `claude` / `codex` binaries next to node are never found.
  bin = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-setup-bin-'));
  await fs.symlink(process.execPath, path.join(bin, 'node'));
});
afterEach(async () => {
  await api.close();
  await fs.rm(home, { recursive: true, force: true });
  await fs.rm(bin, { recursive: true, force: true });
});

/** A clean environment: sandbox HOME, nothing on PATH but node. */
function sandboxEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    HOME: home,
    USERPROFILE: home,
    PATH: bin,
    WHATSAPP_API_BASE_URL: api.url,
    NO_COLOR: '1',
    WHATSAPP_DISABLE_KEYCHAIN: '1', // never touch the real keychain from tests
    ...extra,
  };
}

const setup = (args: string[], extra: Record<string, string> = {}) =>
  runAsync(process.execPath, [CLI, 'setup', ...args], { env: sandboxEnv(extra) });

/** Every file under HOME (outside our own state dir) that mentions the package. */
async function configsMentioningServer(): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  const walk = async (dir: string): Promise<void> => {
    for (const e of await fs.readdir(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name !== '.whatsapp-agents-mcp') await walk(p);
      } else {
        const text = await fs.readFile(p, 'utf8').catch(() => '');
        if (text.includes('whatsapp-agents-mcp')) found.set(path.relative(home, p), text);
      }
    }
  };
  await walk(home);
  return found;
}

const CLIENTS = ['claude-code', 'codex', 'opencode', 'cursor', 'vscode', 'gemini-cli', 'claude-desktop'];

suite('setup command', () => {
  it('saves the key once and registers the server in each chosen client without the key', async () => {
    const r = await setup([...CLIENTS.flatMap((c) => ['--client', c]), '--yes', '--skip-pair'], { WHATSAPP_API_TOKEN: fake.token });
    expect(r.status, r.stdout + r.stderr).toBe(0);

    const cred = path.join(home, '.whatsapp-agents-mcp', 'credentials.json');
    expect(JSON.parse(await fs.readFile(cred, 'utf8'))).toEqual({ token: fake.token });
    expect((await fs.stat(cred)).mode & 0o777).toBe(0o600);

    const configs = await configsMentioningServer();
    expect(configs.size).toBe(CLIENTS.length);
    for (const [file, text] of configs) {
      expect(text, file).toContain('whatsapp');
      expect(text, file).not.toContain(fake.token);
    }
    expect([...configs.keys()].some((f) => f.endsWith('.codex/config.toml'))).toBe(true);
    expect(configs.get('.cursor/mcp.json')).toBeDefined();
    expect(JSON.parse(configs.get('.cursor/mcp.json')!)).toEqual({
      mcpServers: { whatsapp: { command: 'npx', args: ['-y', 'whatsapp-agents-mcp@1'] } },
    });
  });

  it('is idempotent and keeps existing entries in a client config', async () => {
    await fs.mkdir(path.join(home, '.cursor'), { recursive: true });
    await fs.writeFile(path.join(home, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { other: { command: 'other-server' } } }));
    for (let i = 0; i < 2; i++) {
      const r = await setup(['--client', 'cursor', '--yes', '--skip-pair'], { WHATSAPP_API_TOKEN: fake.token });
      expect(r.status, r.stdout + r.stderr).toBe(0);
    }
    const cfg = JSON.parse(await fs.readFile(path.join(home, '.cursor', 'mcp.json'), 'utf8'));
    expect(Object.keys(cfg.mcpServers).sort()).toEqual(['other', 'whatsapp']);
  });

  it('rejects a key WhatsApp does not accept, and writes nothing', async () => {
    const r = await setup(['--client', 'cursor', '--yes', '--skip-pair'], { WHATSAPP_API_TOKEN: 'wrong-key' });
    expect(r.status).toBe(2);
    expect(r.stdout + r.stderr).toMatch(/rejected that key/);
    expect((await configsMentioningServer()).size).toBe(0);
    expect(existsSync(path.join(home, '.whatsapp-agents-mcp', 'credentials.json'))).toBe(false);
  });

  it('rejects unknown clients and requires --client without a terminal', async () => {
    const unknown = await setup(['--client', 'not-a-client', '--yes', '--skip-pair'], { WHATSAPP_API_TOKEN: fake.token });
    expect(unknown.status).toBe(2);
    expect(unknown.stdout + unknown.stderr).toMatch(/Unknown client: not-a-client/);

    const none = await setup(['--yes', '--skip-pair'], { WHATSAPP_API_TOKEN: fake.token });
    expect(none.status).toBe(2);
    expect(none.stdout + none.stderr).toMatch(/--client/);
  });

  it('fails clearly without a key when it cannot prompt', async () => {
    const r = await setup(['--client', 'cursor', '--yes']);
    expect(r.status).toBe(2);
    expect(r.stdout + r.stderr).toMatch(/No API key/);
  });

  it('the server then starts with the saved key (no env var)', async () => {
    expect((await setup(['--client', 'cursor', '--yes', '--skip-pair'], { WHATSAPP_API_TOKEN: fake.token })).status).toBe(0);
    const r = await runAsync(process.execPath, [CLI, '--version'], { env: sandboxEnv() });
    expect(r.stdout.trim()).toMatch(/^\d+\.\d+\.\d+$/);
    // Piped stdin => stdio server; it must load the saved key instead of failing on a missing env var.
    const s = await runAsync(process.execPath, [CLI], { env: sandboxEnv({ WHATSAPP_LOG_LEVEL: 'info' }), timeoutMs: 5000 });
    expect(s.stderr).toMatch(/stdio server ready/);
    expect(s.stderr).not.toMatch(/WHATSAPP_API_TOKEN is required/);
  });

  it('runs interactively in a terminal: key prompt, pairing choice, agent picker', async () => {
    const DOWN = '\x1b[B';
    const res = await runInPty(
      [process.execPath, CLI],
      [
        { expect: 'Paste your WhatsApp agent API key', send: `${fake.token}\r` },
        { expect: 'Pair your phone now?', send: 'n' },
        // Nothing is installed in the sandbox: move to OpenCode (3rd) and select only it.
        { expect: 'Which agents should get WhatsApp?', send: `${DOWN}${DOWN} \r` },
      ],
      { env: sandboxEnv(), stopAt: 'All set.', timeoutMs: 30_000 },
    );
    if (!res) return; // python3 unavailable
    expect(res.timedOut, res.output).toBe(false);
    expect(res.output).toMatch(/whatsapp-agents-mcp setup/);
    expect(res.output).toMatch(/API key accepted/);
    expect(res.output).toMatch(/OpenCode: added/);
    expect(res.output).not.toContain(fake.token);
    const configs = await configsMentioningServer();
    expect([...configs.keys()]).toEqual([expect.stringMatching(/opencode/)]);
  }, 60_000);
});
