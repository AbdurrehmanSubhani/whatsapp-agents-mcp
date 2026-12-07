import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { attachChannel } from '../channel.js';
import { createWhatsAppServer, type ServerDeps } from '../server.js';

export interface StdioOptions {
  channel: boolean;
  permissionRelay: boolean;
  backgroundPoll: boolean;
  /** Called once the client disconnects (stdin EOF). */
  onClose: () => void;
}

export interface Running {
  close(): Promise<void>;
}

export async function startStdio(deps: ServerDeps, o: StdioOptions): Promise<Running> {
  const { feed, logger } = deps;

  if (o.channel) {
    // Claude Code only registers channels on the 2025 (initialize) handshake; a channel server
    // that negotiates 2026-07-28 cannot deliver channel messages. A hand-wired McpServer on
    // StdioServerTransport serves exactly that era, so modern probes fall back to initialize.
    const server = createWhatsAppServer(deps, { channel: true, permissionRelay: o.permissionRelay });
    const detach = attachChannel(server, deps, { permissionRelay: o.permissionRelay });
    server.server.onclose = () => {
      detach();
      o.onClose();
    };
    await server.connect(new StdioServerTransport());
    if (!feed.hasApprovedSenders) {
      logger.warn('no approved senders: inbound messages will be withheld. Run `whatsapp-agents-mcp pair` or set WHATSAPP_ALLOWED_SENDERS.');
    }
    feed.start();
    logger.info('stdio channel server ready', { permissionRelay: o.permissionRelay });
    return {
      close: async () => {
        await feed.stop();
        await server.close();
      },
    };
  }

  // Plain tool server: serves both 2025 (initialize) and 2026-07-28 clients.
  const handle = serveStdio(
    () => {
      const server = createWhatsAppServer(deps);
      server.server.onclose = o.onClose;
      return server;
    },
    { onerror: (e) => logger.error('stdio transport error', { error: e.message }) },
  );
  if (o.backgroundPoll) feed.start();
  logger.info('stdio server ready', { backgroundPoll: o.backgroundPoll });
  return {
    close: async () => {
      await feed.stop();
      await handle.close();
    },
  };
}
