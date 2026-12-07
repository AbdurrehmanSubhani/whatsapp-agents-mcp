import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config.js';
import { credentialsPath, readSavedToken, saveToken } from '../src/credentials.js';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-cfg-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('API key resolution', () => {
  it('falls back to the key saved by setup', () => {
    saveToken(dir, 'saved-key');
    expect(loadConfig({ WHATSAPP_STATE_DIR: dir }, dir).token).toBe('saved-key');
  });

  it('prefers WHATSAPP_API_TOKEN over the saved key', () => {
    saveToken(dir, 'saved-key');
    expect(loadConfig({ WHATSAPP_STATE_DIR: dir, WHATSAPP_API_TOKEN: 'env-key' }, dir).token).toBe('env-key');
  });

  it('explains how to fix a missing key', () => {
    expect(() => loadConfig({ WHATSAPP_STATE_DIR: dir }, dir)).toThrow(ConfigError);
    expect(() => loadConfig({ WHATSAPP_STATE_DIR: dir }, dir)).toThrow(/WHATSAPP_API_TOKEN is required.*setup/);
  });

  it('stores the key owner-only and ignores an unreadable file', () => {
    const file = saveToken(dir, 'k');
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    fs.writeFileSync(credentialsPath(dir), 'not json');
    expect(readSavedToken(dir)).toBeUndefined();
  });
});

describe('file roots', () => {
  it('never defaults to the filesystem root when started with cwd "/"', () => {
    const c = loadConfig({ WHATSAPP_STATE_DIR: dir, WHATSAPP_API_TOKEN: 'k' }, '/');
    expect(c.fileRoots).toEqual([path.join(dir, 'files')]);
  });

  it('defaults to the working directory otherwise', () => {
    const c = loadConfig({ WHATSAPP_STATE_DIR: dir, WHATSAPP_API_TOKEN: 'k' }, dir);
    expect(c.fileRoots).toEqual([dir]);
  });
});
