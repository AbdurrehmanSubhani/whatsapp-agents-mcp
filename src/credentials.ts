import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

/**
 * Where the WhatsApp API key comes from, in order (the same shape as gh, Stripe CLI and Goose):
 *
 *   1. WHATSAPP_API_TOKEN            environment variable (what the MCP spec says stdio servers use)
 *   2. WHATSAPP_API_TOKEN_FILE       path to a file holding the key (Docker/CI secrets)
 *   3. OS keychain                   macOS Keychain, Windows Credential Manager, Linux Secret Service
 *   4. <state dir>/credentials.json  mode 0600, used only when no keychain is available
 *
 * MCP's local-server security guide recommends the OS secret store over plaintext files:
 * https://modelcontextprotocol.io/docs/tutorials/security/local-server-security
 */
export type KeySource = 'env' | 'env-file' | 'keychain' | 'file';

const SERVICE = 'whatsapp-agents-mcp';
const ACCOUNT = 'api-key';
const FILE = 'credentials.json';
const HTTP_TOKEN_FILE = 'http-token';

export class CredentialError extends Error {
  override name = 'CredentialError';
}

/** Minimal keychain interface so tests can inject a fake and never touch the real one. */
export interface Keychain {
  /** Human name, e.g. "macOS Keychain". */
  readonly label: string;
  get(): string | null;
  set(value: string): void;
  delete(): boolean;
}

export function keychainLabel(platform: NodeJS.Platform = process.platform): string {
  if (platform === 'darwin') return 'macOS Keychain';
  if (platform === 'win32') return 'Windows Credential Manager';
  return 'system keyring (Secret Service)';
}

const truthy = (v: string | undefined) => !!v && ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());

/**
 * The OS keychain, or undefined when it is disabled (WHATSAPP_DISABLE_KEYCHAIN=1) or unavailable
 * (native module missing, or no Secret Service on headless Linux / WSL / CI).
 */
export function systemKeychain(env: NodeJS.ProcessEnv = process.env): Keychain | undefined {
  if (truthy(env.WHATSAPP_DISABLE_KEYCHAIN)) return undefined;
  try {
    const { Entry } = createRequire(import.meta.url)('@napi-rs/keyring') as typeof import('@napi-rs/keyring');
    // On Linux, require Secret Service: the kernel keyutils fallback does not survive a reboot.
    const entry = new Entry(SERVICE, ACCOUNT, process.platform === 'linux' ? { linux: { store: 'secret-service' } } : undefined);
    return {
      label: keychainLabel(),
      get: () => entry.getPassword(),
      set: (value) => entry.setPassword(value),
      delete: () => entry.deletePassword(),
    };
  } catch {
    return undefined;
  }
}

export function credentialsPath(stateDir: string): string {
  return path.join(stateDir, FILE);
}

export function readSavedToken(stateDir: string): string | undefined {
  try {
    const data = JSON.parse(fs.readFileSync(credentialsPath(stateDir), 'utf8')) as { token?: unknown };
    return typeof data.token === 'string' && data.token.trim() ? data.token.trim() : undefined;
  } catch {
    return undefined;
  }
}

function keychainGet(keychain: Keychain | undefined): string | undefined {
  if (!keychain) return undefined;
  try {
    return keychain.get()?.trim() || undefined;
  } catch {
    return undefined; // locked/unavailable keychain: fall through to the file
  }
}

export interface ResolvedToken {
  token: string;
  source: KeySource;
  /** Human description of where it came from, never the key itself. */
  where: string;
}

/**
 * `keychain` is required on purpose: `undefined` means "no keychain". A default parameter here
 * would also fire for an explicit `undefined`, silently reading the real OS keychain.
 */
export function resolveToken(env: NodeJS.ProcessEnv, stateDir: string, keychain: Keychain | undefined): ResolvedToken | undefined {
  const fromEnv = env.WHATSAPP_API_TOKEN?.trim();
  if (fromEnv) return { token: fromEnv, source: 'env', where: 'WHATSAPP_API_TOKEN' };

  const file = env.WHATSAPP_API_TOKEN_FILE?.trim();
  if (file) {
    let value: string;
    try {
      value = fs.readFileSync(file, 'utf8').trim();
    } catch (e) {
      throw new CredentialError(`WHATSAPP_API_TOKEN_FILE could not be read (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}): ${file}`);
    }
    if (!value) throw new CredentialError(`WHATSAPP_API_TOKEN_FILE is empty: ${file}`);
    return { token: value, source: 'env-file', where: file };
  }

  const fromKeychain = keychainGet(keychain);
  if (fromKeychain && keychain) return { token: fromKeychain, source: 'keychain', where: keychain.label };

  const fromFile = readSavedToken(stateDir);
  if (fromFile) return { token: fromFile, source: 'file', where: credentialsPath(stateDir) };
  return undefined;
}

export interface StoredToken {
  location: 'keychain' | 'file';
  where: string;
  /** Why the keychain was not used, when it wasn't. */
  fallbackReason?: string;
}

/** Store in the keychain when possible (and remove any old plaintext copy); otherwise a 0600 file. */
export function storeToken(stateDir: string, token: string, keychain: Keychain | undefined, reasonIfNone = 'no system keychain available'): StoredToken {
  if (keychain) {
    try {
      keychain.set(token);
      if (keychain.get() !== token) throw new Error('read-back mismatch');
      fs.rmSync(credentialsPath(stateDir), { force: true });
      return { location: 'keychain', where: keychain.label };
    } catch (e) {
      return { ...writeFile(stateDir, token), fallbackReason: `${keychain.label} unavailable: ${(e as Error).message}` };
    }
  }
  return { ...writeFile(stateDir, token), fallbackReason: reasonIfNone };
}

function writeFile(stateDir: string, token: string): StoredToken {
  const file = credentialsPath(stateDir);
  writePrivate(file, JSON.stringify({ token }, null, 2) + '\n');
  return { location: 'file', where: file };
}

/** Atomically write an owner-only file. `wx` never writes through a pre-existing file or symlink. */
function writePrivate(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, content, { mode: 0o600, flag: 'wx' });
  fs.renameSync(tmp, file);
}

export function httpTokenPath(stateDir: string): string {
  return path.join(stateDir, HTTP_TOKEN_FILE);
}

/**
 * Bearer token for the HTTP transport on loopback when none is configured: read from
 * `<state dir>/http-token`, or created there once (256 random bits, mode 0600) so clients keep working
 * across restarts. Without it, any local process or user could drive the agent.
 */
export function loadOrCreateHttpToken(stateDir: string): { token: string; file: string } {
  const file = httpTokenPath(stateDir);
  try {
    const token = fs.readFileSync(file, 'utf8').trim();
    if (token.length < 16) throw new CredentialError(`${file} holds a token shorter than 16 characters; delete it to generate a new one.`);
    return { token, file };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  const token = randomBytes(32).toString('hex');
  writePrivate(file, token + '\n');
  return { token, file };
}

/** Remove the saved key from the keychain and the file. */
export function deleteStoredToken(stateDir: string, keychain: Keychain | undefined): { keychain: boolean; file: boolean } {
  let fromKeychain = false;
  if (keychain) {
    try {
      fromKeychain = keychain.delete();
    } catch {
      fromKeychain = false;
    }
  }
  const file = credentialsPath(stateDir);
  const hadFile = fs.existsSync(file);
  fs.rmSync(file, { force: true });
  return { keychain: fromKeychain, file: hadFile };
}
