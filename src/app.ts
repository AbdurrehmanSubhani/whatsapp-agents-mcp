import type { Config } from './config.js';
import { UpdateFeed } from './feed.js';
import type { Logger } from './logger.js';
import type { ServerDeps } from './server.js';
import { StateStore } from './state.js';
import { WhatsAppClient } from './whatsapp/client.js';

export interface AppOverrides {
  fetch?: typeof globalThis.fetch;
  /** Treat every sender as approved (used by `pair`). */
  allowAllSenders?: boolean;
}

/** Wire the long-lived, process-wide pieces shared by every MCP server instance. */
export async function createDeps(config: Config, logger: Logger, o: AppOverrides = {}): Promise<ServerDeps> {
  const client = new WhatsAppClient({ token: config.token, baseUrl: config.baseUrl, logger, ...(o.fetch ? { fetch: o.fetch } : {}) });
  const store = await StateStore.open(config.stateDir, config.token);
  const feed = new UpdateFeed({
    client,
    store,
    startFrom: config.startFrom,
    allowedSenders: config.allowedSenders,
    allowAllSenders: o.allowAllSenders ?? config.allowAllSenders,
    logger,
  });
  return { client, feed, store, config, logger };
}
