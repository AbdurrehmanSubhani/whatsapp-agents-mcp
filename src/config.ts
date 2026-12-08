import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { resolveToken, systemKeychain, type KeySource, type Keychain, type ResolvedToken } from './credentials.js';
import { insecureUrlReason } from './net.js';

/** Comma-separated list → trimmed, non-empty strings. */
const csv = z
  .string()
  .default('')
  .transform((s) =>
    s
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean),
  );

const bool = z
  .enum(['1', '0', 'true', 'false', 'yes', 'no', 'on', 'off', ''])
  .default('')
  .transform((v) => (v === '' ? undefined : ['1', 'true', 'yes', 'on'].includes(v)));

const TOKEN_REQUIRED =
  'WHATSAPP_API_TOKEN is required. Run `npx -y whatsapp-agents-mcp setup` to save your agent API key, or set WHATSAPP_API_TOKEN (WhatsApp > Settings > Agents > your agent > Chat info > API key).';

const EnvSchema = z.object({
  /** Optional here: falls back to the key saved by `setup`. */
  WHATSAPP_API_TOKEN: z
    .string()
    .trim()
    .optional()
    .transform((v) => v || undefined),
  /** https only; plain http is accepted for loopback (local mocks), since the API key rides on every request. */
  WHATSAPP_API_BASE_URL: z
    .url({ protocol: /^https?$/ })
    .default('https://api.whatsapp.com/agent/v1')
    .superRefine((url, ctx) => {
      const reason = insecureUrlReason(url);
      if (reason) ctx.addIssue({ code: 'custom', message: reason });
    }),
  /** `user:<id>` identifiers allowed to reach the model, or `*` for anyone. Merged with senders saved by `pair`. */
  WHATSAPP_ALLOWED_SENDERS: csv,
  WHATSAPP_STATE_DIR: z.string().default(path.join(os.homedir(), '.whatsapp-agents-mcp')),
  /** Directories tools may read uploads from and write downloads to. First entry receives downloads. */
  WHATSAPP_FILE_ROOTS: csv,
  /** `new`: ignore anything received before this server first ran. `all`: replay the retained 30-day backlog. */
  WHATSAPP_START_FROM: z.enum(['new', 'all']).default('new'),
  /** Poll continuously in the background. Defaults to on for HTTP and channel mode, off for plain stdio. */
  WHATSAPP_BACKGROUND_POLL: bool,
  /** Relay the client's tool-permission prompts to WhatsApp (channel mode only). */
  WHATSAPP_PERMISSION_RELAY: bool,
  WHATSAPP_LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),

  MCP_HTTP_HOST: z.string().default('127.0.0.1'),
  MCP_HTTP_PORT: z.coerce.number().int().min(0).max(65535).default(3000),
  MCP_HTTP_PATH: z.string().startsWith('/').default('/mcp'),
  MCP_HTTP_BEARER_TOKEN: z.string().min(16, 'MCP_HTTP_BEARER_TOKEN must be at least 16 characters').optional(),
  /** Serve HTTP on loopback with no token at all. Any local process or user can then use the agent. */
  MCP_HTTP_NO_AUTH: bool,
  /** Extra Host header names accepted when binding to a non-loopback interface. */
  MCP_HTTP_ALLOWED_HOSTS: csv,
  /** Extra Origin hostnames accepted (browser clients). */
  MCP_HTTP_ALLOWED_ORIGINS: csv,
});

export type Env = z.infer<typeof EnvSchema>;

export interface Config {
  token: string;
  /** Where the key came from (env, env-file, keychain or file); never logged with the key. */
  tokenSource: KeySource;
  baseUrl: string;
  allowedSenders: string[];
  allowAllSenders: boolean;
  stateDir: string;
  fileRoots: string[];
  downloadDir: string;
  startFrom: 'new' | 'all';
  backgroundPoll: boolean | undefined;
  permissionRelay: boolean;
  logLevel: 'debug' | 'info' | 'warn' | 'error';
  http: {
    host: string;
    port: number;
    path: string;
    bearerToken: string | undefined;
    noAuth: boolean;
    allowedHosts: string[];
    allowedOrigins: string[];
  };
}

export class ConfigError extends Error {
  override name = 'ConfigError';
}

const PARTICIPANT = /^user:\d+$/;

export interface LoadConfigOptions {
  /** Keychain to read the saved key from; `null` disables it (tests). Defaults to the OS keychain. */
  keychain?: Keychain | null;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd(), opts: LoadConfigOptions = {}): Config {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  ${i.path.join('.') || '(env)'}: ${i.message}`);
    throw new ConfigError(`Invalid configuration:\n${lines.join('\n')}`);
  }
  const e = parsed.data;

  const allowAllSenders = e.WHATSAPP_ALLOWED_SENDERS.includes('*');
  const allowedSenders = e.WHATSAPP_ALLOWED_SENDERS.filter((s) => s !== '*');
  const bad = allowedSenders.filter((s) => !PARTICIPANT.test(s));
  if (bad.length) throw new ConfigError(`WHATSAPP_ALLOWED_SENDERS entries must look like user:<digits>; got ${bad.join(', ')}`);
  if (allowAllSenders && e.WHATSAPP_PERMISSION_RELAY) {
    throw new ConfigError(
      'WHATSAPP_PERMISSION_RELAY cannot be used with WHATSAPP_ALLOWED_SENDERS=*: anyone who can message the agent could approve tool use. List the approved user:<id> senders instead.',
    );
  }

  const stateDir = resolveStateDir(env);
  let resolved: ResolvedToken | undefined;
  try {
    const keychain = opts.keychain === undefined ? systemKeychain(env) : (opts.keychain ?? undefined);
    resolved = resolveToken(env, stateDir, keychain);
  } catch (err) {
    throw new ConfigError((err as Error).message);
  }
  if (!resolved) throw new ConfigError(TOKEN_REQUIRED);
  const { token, source: tokenSource } = resolved;

  // Some clients (e.g. desktop apps) start servers with cwd "/" or the home folder: never default
  // to the whole disk or the whole home folder.
  const here = path.resolve(cwd);
  const tooBroad = here === path.parse(here).root || here === path.resolve(os.homedir());
  const defaultRoot = tooBroad ? path.join(stateDir, 'files') : cwd;
  const fileRoots = (e.WHATSAPP_FILE_ROOTS.length ? e.WHATSAPP_FILE_ROOTS : [defaultRoot]).map((p) =>
    path.resolve(cwd, expandHome(p)),
  );

  return {
    token,
    tokenSource,
    baseUrl: e.WHATSAPP_API_BASE_URL.replace(/\/+$/, ''),
    allowedSenders,
    allowAllSenders,
    stateDir,
    fileRoots,
    downloadDir: path.join(fileRoots[0]!, 'whatsapp-media'),
    startFrom: e.WHATSAPP_START_FROM,
    backgroundPoll: e.WHATSAPP_BACKGROUND_POLL,
    permissionRelay: e.WHATSAPP_PERMISSION_RELAY ?? false,
    logLevel: e.WHATSAPP_LOG_LEVEL,
    http: {
      host: e.MCP_HTTP_HOST,
      port: e.MCP_HTTP_PORT,
      path: e.MCP_HTTP_PATH,
      bearerToken: e.MCP_HTTP_BEARER_TOKEN,
      noAuth: e.MCP_HTTP_NO_AUTH ?? false,
      allowedHosts: e.MCP_HTTP_ALLOWED_HOSTS,
      allowedOrigins: e.MCP_HTTP_ALLOWED_ORIGINS,
    },
  };
}

/** Where state and the saved API key live (WHATSAPP_STATE_DIR, default ~/.whatsapp-agents-mcp). */
export function resolveStateDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.resolve(expandHome(env.WHATSAPP_STATE_DIR?.trim() || path.join(os.homedir(), '.whatsapp-agents-mcp')));
}

function expandHome(p: string): string {
  return p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : p;
}
