import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config.js';
import {
  credentialsPath,
  deleteStoredToken,
  readSavedToken,
  resolveToken,
  storeToken,
  systemKeychain,
  type Keychain,
} from '../src/credentials.js';

/** In-memory keychain; `broken` makes every call throw (locked/unavailable keychain). */
function fakeKeychain(initial: string | null = null, broken = false): Keychain & { value: string | null } {
  const k = {
    label: 'Test Keychain',
    value: initial,
    get() {
      if (broken) throw new Error('keychain locked');
      return k.value;
    },
    set(v: string) {
      if (broken) throw new Error('keychain locked');
      k.value = v;
    },
    delete() {
      if (broken) throw new Error('keychain locked');
      const had = k.value !== null;
      k.value = null;
      return had;
    },
  };
  return k;
}

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-cfg-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const writeFileKey = (token: string) => storeToken(dir, token, undefined);

describe('API key resolution order', () => {
  it('env var > env file > keychain > credentials file', () => {
    const keyFile = path.join(dir, 'secret.txt');
    fs.writeFileSync(keyFile, 'from-env-file\n');
    writeFileKey('from-file');
    const kc = fakeKeychain('from-keychain');

    expect(resolveToken({ WHATSAPP_API_TOKEN: 'from-env', WHATSAPP_API_TOKEN_FILE: keyFile }, dir, kc)).toMatchObject({ token: 'from-env', source: 'env' });
    expect(resolveToken({ WHATSAPP_API_TOKEN_FILE: keyFile }, dir, kc)).toMatchObject({ token: 'from-env-file', source: 'env-file' });
    expect(resolveToken({}, dir, kc)).toMatchObject({ token: 'from-keychain', source: 'keychain', where: 'Test Keychain' });
    expect(resolveToken({}, dir, undefined)).toMatchObject({ token: 'from-file', source: 'file' });
  });

  it('falls back to the file when the keychain throws', () => {
    writeFileKey('from-file');
    expect(resolveToken({}, dir, fakeKeychain(null, true))).toMatchObject({ token: 'from-file', source: 'file' });
  });

  it('reports an unreadable or empty WHATSAPP_API_TOKEN_FILE instead of silently ignoring it', () => {
    expect(() => resolveToken({ WHATSAPP_API_TOKEN_FILE: path.join(dir, 'missing') }, dir, undefined)).toThrow(/could not be read/);
    fs.writeFileSync(path.join(dir, 'empty'), '  \n');
    expect(() => resolveToken({ WHATSAPP_API_TOKEN_FILE: path.join(dir, 'empty') }, dir, undefined)).toThrow(/is empty/);
  });

  it('loadConfig uses the keychain and records the source, and explains a missing key', () => {
    const c = loadConfig({ WHATSAPP_STATE_DIR: dir }, dir, { keychain: fakeKeychain('kc-key') });
    expect(c).toMatchObject({ token: 'kc-key', tokenSource: 'keychain' });
    expect(() => loadConfig({ WHATSAPP_STATE_DIR: dir }, dir, { keychain: null })).toThrow(ConfigError);
    expect(() => loadConfig({ WHATSAPP_STATE_DIR: dir }, dir, { keychain: null })).toThrow(/WHATSAPP_API_TOKEN is required.*setup/);
  });

  it('WHATSAPP_DISABLE_KEYCHAIN turns the system keychain off', () => {
    expect(systemKeychain({ WHATSAPP_DISABLE_KEYCHAIN: '1' })).toBeUndefined();
  });
});

describe('storing the key', () => {
  it('prefers the keychain and removes any old plaintext copy', () => {
    writeFileKey('old');
    const kc = fakeKeychain();
    expect(storeToken(dir, 'new', kc)).toEqual({ location: 'keychain', where: 'Test Keychain' });
    expect(kc.value).toBe('new');
    expect(fs.existsSync(credentialsPath(dir))).toBe(false);
  });

  it('falls back to an owner-only file when the keychain fails, and says why', () => {
    const r = storeToken(dir, 'k', fakeKeychain(null, true));
    expect(r.location).toBe('file');
    expect(r.fallbackReason).toMatch(/unavailable: keychain locked/);
    expect(readSavedToken(dir)).toBe('k');
    expect(fs.statSync(credentialsPath(dir)).mode & 0o777).toBe(0o600);
  });

  it('ignores a corrupt credentials file', () => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(credentialsPath(dir), 'not json');
    expect(readSavedToken(dir)).toBeUndefined();
  });

  it('logout removes the key from both places', () => {
    const kc = fakeKeychain('k');
    writeFileKey('k');
    expect(deleteStoredToken(dir, kc)).toEqual({ keychain: true, file: true });
    expect(kc.value).toBeNull();
    expect(deleteStoredToken(dir, kc)).toEqual({ keychain: false, file: false });
  });
});

describe('sender gating', () => {
  it('refuses permission relay when anyone may message the agent', () => {
    const env = { WHATSAPP_STATE_DIR: dir, WHATSAPP_API_TOKEN: 'k', WHATSAPP_PERMISSION_RELAY: '1' };
    expect(() => loadConfig({ ...env, WHATSAPP_ALLOWED_SENDERS: '*' }, dir)).toThrow(/WHATSAPP_PERMISSION_RELAY.*\*/);
    expect(loadConfig({ ...env, WHATSAPP_ALLOWED_SENDERS: 'user:1' }, dir).permissionRelay).toBe(true);
  });
});

describe('API base URL', () => {
  it('rejects plain http unless it points at loopback', () => {
    const env = { WHATSAPP_STATE_DIR: dir, WHATSAPP_API_TOKEN: 'k' };
    expect(() => loadConfig({ ...env, WHATSAPP_API_BASE_URL: 'http://api.whatsapp.com/agent/v1' }, dir)).toThrow(/https/);
    expect(loadConfig({ ...env, WHATSAPP_API_BASE_URL: 'http://127.0.0.1:9/agent/v1' }, dir).baseUrl).toBe('http://127.0.0.1:9/agent/v1');
  });
});

describe('file roots', () => {
  it('never defaults to the filesystem root when started with cwd "/"', () => {
    const c = loadConfig({ WHATSAPP_STATE_DIR: dir, WHATSAPP_API_TOKEN: 'k' }, '/');
    expect(c.fileRoots).toEqual([path.join(dir, 'files')]);
  });

  it('never defaults to the home directory', () => {
    const c = loadConfig({ WHATSAPP_STATE_DIR: dir, WHATSAPP_API_TOKEN: 'k' }, os.homedir());
    expect(c.fileRoots).toEqual([path.join(dir, 'files')]);
  });

  it('defaults to the working directory otherwise', () => {
    const c = loadConfig({ WHATSAPP_STATE_DIR: dir, WHATSAPP_API_TOKEN: 'k' }, dir);
    expect(c.fileRoots).toEqual([dir]);
  });
});
