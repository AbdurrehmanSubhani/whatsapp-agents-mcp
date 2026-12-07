import fs from 'node:fs';
import path from 'node:path';

/**
 * The API key saved by `setup`, so MCP client configs never have to contain it.
 * `WHATSAPP_API_TOKEN` in the environment always takes precedence.
 */
const FILE = 'credentials.json';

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

/** Write atomically with owner-only permissions. */
export function saveToken(stateDir: string, token: string): string {
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const file = credentialsPath(stateDir);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ token }, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
  return file;
}
