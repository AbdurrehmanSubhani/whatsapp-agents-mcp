#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { createDeps } from './app.js';
import { ConfigError, loadConfig, resolveStateDir } from './config.js';
import { deleteStoredToken, systemKeychain } from './credentials.js';
import { createLogger } from './logger.js';
import { newPairingCode, waitForPairing } from './pairing.js';
import { runSetup } from './setup/wizard.js';
import { startHttp } from './transports/http.js';
import { startStdio } from './transports/stdio.js';
import { SERVER_NAME, SERVER_VERSION } from './version.js';

const REPO = 'https://github.com/AbdurrehmanSubhani/whatsapp-agents-mcp';

const HELP = `${SERVER_NAME} ${SERVER_VERSION}
MCP server for the WhatsApp Agent Platform.

Usage:
  ${SERVER_NAME}                        In a terminal: run setup. Launched by an MCP client: serve over stdio.
  ${SERVER_NAME} setup                  Save your API key, pair your phone, add the server to your agents
  ${SERVER_NAME} stdio [--channel]      Serve MCP over stdio
  ${SERVER_NAME} http [--host H] [--port P]
                                        Serve MCP over Streamable HTTP
  ${SERVER_NAME} pair                   Approve the WhatsApp account that may reach the model
  ${SERVER_NAME} logout                 Remove the saved API key (keychain and file)

Setup options (for scripts and CI):
  --client <id>  Agent to configure; repeatable (e.g. claude-code, codex, opencode, cursor, vscode)
  --yes          Don't prompt; take the key from WHATSAPP_API_TOKEN or the saved key
  --skip-pair    Don't pair a phone
  --insecure-storage
                 Save the key in a 0600 file instead of the OS keychain

Server options:
  --channel      Live push: send inbound messages into the session (MCP clients with channel support)
  --host, --port Override MCP_HTTP_HOST / MCP_HTTP_PORT
  -h, --help     Show this help
  -v, --version  Show the version

Docs: ${REPO}`;

const COMMANDS = ['setup', 'stdio', 'http', 'pair', 'logout'];

async function main(argv: string[]): Promise<number | void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      channel: { type: 'boolean', default: false },
      host: { type: 'string' },
      port: { type: 'string' },
      client: { type: 'string', multiple: true },
      yes: { type: 'boolean', default: false },
      'skip-pair': { type: 'boolean', default: false },
      'insecure-storage': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
      version: { type: 'boolean', short: 'v', default: false },
    },
  });
  if (values.help) return void process.stdout.write(HELP + '\n');
  if (values.version) return void process.stdout.write(SERVER_VERSION + '\n');

  const tty = process.stdin.isTTY === true;
  // MCP clients pipe stdin, so a bare invocation from a terminal is a person who wants setup.
  const command = positionals[0] ?? (tty ? 'setup' : 'stdio');
  if (!COMMANDS.includes(command) || positionals.length > 1) {
    throw new ConfigError(`Unknown command "${positionals.join(' ')}". Run with --help.`);
  }
  if (values.channel && command !== 'stdio') throw new ConfigError('--channel is only supported with the stdio transport.');
  if (command !== 'setup' && (values.client?.length || values.yes || values['skip-pair'] || values['insecure-storage'])) {
    throw new ConfigError('--client, --yes, --skip-pair and --insecure-storage only apply to `setup`.');
  }

  if (command === 'logout') {
    const stateDir = resolveStateDir();
    const keychain = systemKeychain();
    const removed = deleteStoredToken(stateDir, keychain);
    const parts = [
      removed.keychain ? `removed from your ${keychain?.label}` : undefined,
      removed.file ? 'removed the credentials file' : undefined,
    ].filter(Boolean);
    process.stdout.write(parts.length ? `API key ${parts.join(' and ')}.\n` : 'No saved API key found.\n');
    if (process.env.WHATSAPP_API_TOKEN) process.stdout.write('Note: WHATSAPP_API_TOKEN is still set in your environment.\n');
    return;
  }

  if (command === 'setup') {
    return runSetup({
      interactive: tty && !values.yes,
      ...(values.client?.length ? { clients: values.client } : {}),
      skipPair: values['skip-pair'],
      insecureStorage: values['insecure-storage'],
    });
  }

  let config: ReturnType<typeof loadConfig>;
  try {
    config = loadConfig();
  } catch (e) {
    if (command === 'stdio' && tty) process.stderr.write(terminalHint(false));
    throw e;
  }
  const logger = createLogger(config.logLevel);
  logger.debug('api key loaded', { source: config.tokenSource });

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
    if (tty) process.stderr.write(terminalHint(true));
  }
}

/** Shown (on stderr) only when a person runs `stdio` directly in a terminal. */
export function terminalHint(waiting: boolean): string {
  return [
    '',
    `${SERVER_NAME} is an MCP server. Your MCP client starts it and talks to it over stdin/stdout.`,
    '',
    ...(waiting ? ['It is running and waiting for a client now. Press Ctrl+C to exit.', ''] : []),
    `  Set everything up:           npx -y ${SERVER_NAME} setup`,
    `  Add it to a client by hand:  ${REPO}#setup-by-client`,
    `  Try the tools in a browser:  npx @modelcontextprotocol/inspector -e WHATSAPP_API_TOKEN=your-key npx -y ${SERVER_NAME} stdio`,
    '',
    '',
  ].join('\n');
}

/** Approve a sender by having them send a one-time code to the agent. */
async function pair(config: ReturnType<typeof loadConfig>, logger: ReturnType<typeof createLogger>): Promise<void> {
  const deps = await createDeps(config, logger, { allowAllSenders: true });
  const code = newPairingCode();
  process.stdout.write(`Send this code to your WhatsApp agent from the account you want to approve:\n\n    ${code}\n\nWaiting (5 minutes)…\n`);
  try {
    const who = await waitForPairing(deps, code);
    process.stdout.write(`Approved ${who.id}${who.name ? ` (${who.name})` : ''}. Saved to ${deps.store.file}\n`);
  } catch (e) {
    throw new ConfigError((e as Error).message);
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    if (typeof code === 'number' && code !== 0) process.exit(code);
  },
  (e: unknown) => {
    if (e instanceof ConfigError) {
      process.stderr.write(`${e.message}\n`);
      process.exit(2);
    }
    process.stderr.write(`${(e as Error).stack ?? String(e)}\n`);
    process.exit(1);
  },
);
