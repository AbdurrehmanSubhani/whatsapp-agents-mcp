import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createDeps } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { silentLogger } from '../../src/logger.js';
import type { ServerDeps } from '../../src/server.js';
import { FakeWhatsApp } from './fakeWhatsApp.js';

export interface Harness {
  fake: FakeWhatsApp;
  deps: ServerDeps;
  dir: string;
  cleanup: () => Promise<void>;
}

export async function makeHarness(env: Record<string, string> = {}, fake = new FakeWhatsApp()): Promise<Harness> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-mcp-test-'));
  await fs.mkdir(path.join(dir, 'files'));
  const config = loadConfig(
    {
      WHATSAPP_API_TOKEN: fake.token,
      WHATSAPP_API_BASE_URL: fake.baseUrl,
      WHATSAPP_STATE_DIR: path.join(dir, 'state'),
      WHATSAPP_FILE_ROOTS: path.join(dir, 'files'),
      WHATSAPP_ALLOWED_SENDERS: fake.creator,
      ...env,
    },
    dir,
  );
  const deps = await createDeps(config, silentLogger, { fetch: fake.fetch });
  return {
    fake,
    deps,
    dir,
    cleanup: async () => {
      await deps.feed.stop();
      await fs.rm(dir, { recursive: true, force: true });
    },
  };
}
