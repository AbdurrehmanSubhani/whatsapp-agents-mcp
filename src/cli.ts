#!/usr/bin/env node
import { randomInt } from 'node:crypto';
import { parseArgs } from 'node:util';
import { createDeps } from './app.js';
import { ConfigError, loadConfig } from './config.js';
import { createLogger } from './logger.js';
import { startHttp } from './transports/http.js';
import { startStdio } from './transports/stdio.js';
import { SERVER_NAME, SERVER_VERSION } from './version.js';

const HELP = `${SERVER_NAME} ${SERVER_VERSION}
MCP server for the WhatsApp Agent Platform.

Usage:
  ${SERVER_NAME} [stdio] [--channel]   Serve MCP over stdio (default)
  ${SERVER_NAME} http [--host H] [--port P]
                                        Serve MCP over Streamable HTTP
  ${SERVER_NAME} pair                  Approve the WhatsApp account that may reach the model

Options:
  --channel      Live push: send inbound messages into the session (MCP clients with channel support)
  --host, --port Override MCP_HTTP_HOST / MCP_HTTP_PORT
  -h, --help     Show this help
  -v, --version  Show the version

Environment: WHATSAPP_API_TOKEN (required). See README for the full list.`;

async function main(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      channel: { type: 'boolean', default: false },
      host: { type: 'string' },
      port: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
      version: { type: 'boolean', short: 'v', default: false },
    },
  });
  if (values.help) return void process.stdout.write(HELP + '\n');
  if (values.version) return void process.stdout.write(SERVER_VERSION + '\n');

  const command = positionals[0] ?? 'stdio';
  if (!['stdio', 'http', 'pair'].includes(command) || positionals.length > 1) {
    throw new ConfigError(`Unknown command "${positionals.join(' ')}". Run with --help.`);
  }
  if (values.channel && command !== 'stdio') throw new ConfigError('--channel is only supported with the stdio transport.');

  const config = loadConfig();
  const logger = createLogger(config.logLevel);

  if (command === 'pair') return pair(config, logger);

  const deps = await createDeps(config, logger);
  let running: { close(): Promise<void> } | undefined;
  let shuttingDown = false;
  const shutdown = async (reason: string, code = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('shutting down', { reason });
    const force = setTimeout(() => process.exit(code), 5000);
    force.unref();
    try {
      await running?.close();
    } finally {
      process.exit(code);
    }
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  if (command === 'http') {
    const port = values.port !== undefined ? Number(values.port) : config.http.port;
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new ConfigError(`Invalid --port ${values.port}`);
    running = await startHttp(deps, {
      host: values.host ?? config.http.host,
      port,
      backgroundPoll: config.backgroundPoll ?? true,
    });
  } else {
    running = await startStdio(deps, {
      channel: values.channel,
      permissionRelay: values.channel && config.permissionRelay,
      backgroundPoll: config.backgroundPoll ?? values.channel,
      onClose: () => void shutdown('client disconnected'),
    });
  }
}

/** Approve a sender by having them send a one-time code to the agent. */
async function pair(config: ReturnType<typeof loadConfig>, logger: ReturnType<typeof createLogger>): Promise<void> {
  const deps = await createDeps(config, logger, { allowAllSenders: true });
  const code = String(randomInt(100000, 1000000));
  process.stdout.write(`Send this code to your WhatsApp agent from the account you want to approve:\n\n    ${code}\n\nWaiting (5 minutes)…\n`);

  const deadline = Date.now() + 5 * 60_000;
  const { store } = deps;
  return new Promise<void>((resolve, reject) => {
    deps.feed.on('message', (e) => {
      if (e.message.type !== 'text' || e.message.text?.body.trim() !== code) return;
      const id = e.message.from;
      void store
        .update((s) => {
          if (!s.pairedSenders.includes(id)) s.pairedSenders.push(id);
          s.lastSender = id;
        })
        .then(async () => {
          await deps.feed.stop();
          process.stdout.write(`Approved ${id}${e.senderName ? ` (${e.senderName})` : ''}. Saved to ${store.file}\n`);
          resolve();
        }, reject);
    });
    deps.feed.start();
    setTimeout(() => {
      void deps.feed.stop().then(() => reject(new ConfigError('Timed out waiting for the pairing code.')));
    }, deadline - Date.now()).unref();
  });
}

main(process.argv.slice(2)).catch((e: unknown) => {
  if (e instanceof ConfigError) {
    process.stderr.write(`${e.message}\n`);
    process.exit(2);
  }
  process.stderr.write(`${(e as Error).stack ?? String(e)}\n`);
  process.exit(1);
});
