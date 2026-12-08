import { agents, detectGlobalAgents, getAgentTypes, upsertServer, type AgentType } from 'add-mcp';
import { x } from 'tinyexec';
import { SERVER_NAME, SERVER_VERSION } from '../version.js';

/** Name of the entry written into each client's MCP config. */
export const ENTRY_NAME = 'whatsapp';
/**
 * `npx` runs whatever version the spec resolves to on every client launch, with access to the API key.
 * Pinning the major version keeps fixes flowing while a future breaking (or hijacked new-major) release
 * is never pulled in unasked.
 */
export const PACKAGE_SPEC = `${SERVER_NAME}@${SERVER_VERSION.split('.')[0]}`;
/** The key lives in the keychain or credentials file, so client configs carry no secrets. */
export const SERVER_COMMAND = { command: 'npx', args: ['-y', PACKAGE_SPEC] };

/**
 * Clients whose own CLI we prefer when it is installed. Editing their config files
 * directly has drawbacks: `~/.claude.json` is rewritten by a running Claude Code and
 * ignores CLAUDE_CONFIG_DIR profiles, and re-serialising `~/.codex/config.toml` drops
 * the user's comments. Everything else is written by add-mcp.
 */
const NATIVE_CLI: Partial<Record<AgentType, { bin: string; remove: string[]; add: string[] }>> = {
  'claude-code': {
    bin: 'claude',
    remove: ['mcp', 'remove', '--scope', 'user', ENTRY_NAME],
    add: ['mcp', 'add', '--scope', 'user', ENTRY_NAME, '--', SERVER_COMMAND.command, ...SERVER_COMMAND.args],
  },
  codex: {
    bin: 'codex',
    remove: ['mcp', 'remove', ENTRY_NAME],
    add: ['mcp', 'add', ENTRY_NAME, '--', SERVER_COMMAND.command, ...SERVER_COMMAND.args],
  },
};

/** Listed first, in this order; the rest follow alphabetically. */
const POPULAR: AgentType[] = [
  'claude-code',
  'codex',
  'opencode',
  'cursor',
  'vscode',
  'gemini-cli',
  'claude-desktop',
  'windsurf',
  'github-copilot-cli',
  'zed',
  'cline',
  'goose',
  'kiro-cli',
  'antigravity',
];

export interface ClientInfo {
  id: AgentType;
  label: string;
  detected: boolean;
  via: 'cli' | 'config';
  configPath: string;
}

export interface InstallOutcome {
  client: ClientInfo;
  ok: boolean;
  detail: string;
}

export interface ClientOptions {
  /** Use the clients' own CLIs when available (disable in tests). */
  preferNativeCli?: boolean;
}

async function hasBinary(bin: string): Promise<boolean> {
  try {
    const r = await x(bin, ['--version'], { timeout: 15_000, throwOnError: false });
    return r.exitCode === 0;
  } catch {
    return false;
  }
}

export function isClientId(id: string): id is AgentType {
  return (getAgentTypes() as string[]).includes(id);
}

export async function listClients(o: ClientOptions = {}): Promise<ClientInfo[]> {
  const preferNative = o.preferNativeCli ?? true;
  const [detected, native] = await Promise.all([
    detectGlobalAgents().then((d) => new Set<AgentType>(d)),
    Promise.all(
      Object.entries(NATIVE_CLI).map(async ([id, n]) => [id, preferNative && (await hasBinary(n.bin))] as const),
    ).then((pairs) => new Map<string, boolean>(pairs)),
  ]);
  const rank = (id: AgentType) => {
    const i = POPULAR.indexOf(id);
    return i === -1 ? POPULAR.length : i;
  };
  return getAgentTypes()
    .map((id) => ({
      id,
      label: agents[id].displayName,
      detected: detected.has(id) || native.get(id) === true,
      via: native.get(id) ? ('cli' as const) : ('config' as const),
      configPath: agents[id].configPath,
    }))
    .sort((a, b) => Number(b.detected) - Number(a.detected) || rank(a.id) - rank(b.id) || a.label.localeCompare(b.label));
}

/** Add (or replace) the whatsapp entry in one client, user/global scope. */
export async function installInto(client: ClientInfo): Promise<InstallOutcome> {
  const native = NATIVE_CLI[client.id];
  if (client.via === 'cli' && native) {
    // Re-running setup must be idempotent: remove a previous entry first (ignore "not found").
    await x(native.bin, native.remove, { timeout: 30_000, throwOnError: false });
    const r = await x(native.bin, native.add, { timeout: 60_000, throwOnError: false });
    if (r.exitCode === 0) return { client, ok: true, detail: `${native.bin} mcp add` };
    const why = (r.stderr || r.stdout).trim().split('\n').filter(Boolean).at(-1) ?? `exit code ${r.exitCode}`;
    return { client, ok: false, detail: why };
  }
  const res = upsertServer(client.id, ENTRY_NAME, { ...SERVER_COMMAND, args: [...SERVER_COMMAND.args] });
  return res.success ? { client, ok: true, detail: res.path } : { client, ok: false, detail: res.error ?? 'unknown error' };
}
