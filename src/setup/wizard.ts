import os from 'node:os';
import * as p from '@clack/prompts';
import { createDeps } from '../app.js';
import { loadConfig, resolveStateDir } from '../config.js';
import { resolveToken, storeToken, systemKeychain } from '../credentials.js';
import { silentLogger } from '../logger.js';
import { newPairingCode, pairedSenders, waitForPairing } from '../pairing.js';
import { SERVER_NAME } from '../version.js';
import { WhatsAppClient } from '../whatsapp/client.js';
import { WhatsAppApiError, WhatsAppErrorCode } from '../whatsapp/errors.js';
import { getAgentTypes } from 'add-mcp';
import { installInto, isClientId, listClients, type ClientInfo } from './clients.js';

export interface SetupOptions {
  /** Prompt the user. When false, everything comes from flags and the environment. */
  interactive: boolean;
  /** Client ids to configure (skips the picker). */
  clients?: string[];
  skipPair?: boolean;
  env?: NodeJS.ProcessEnv;
  /** Use the clients' own CLIs when installed (disabled in tests). */
  preferNativeCli?: boolean;
  /** Store the key in a 0600 file instead of the OS keychain (like `gh auth login --insecure-storage`). */
  insecureStorage?: boolean;
}

const KEY_HELP = 'WhatsApp > Settings > Agents > your agent > Chat info > API key';
const DOCS = 'https://github.com/AbdurrehmanSubhani/whatsapp-agents-mcp';

class Cancelled extends Error {}

/** Unwrap a clack answer; Ctrl+C / Esc returns a cancel symbol, which aborts setup. */
function answer<T>(value: T): Exclude<T, symbol> {
  if (p.isCancel(value)) throw new Cancelled();
  return value as Exclude<T, symbol>;
}

const tilde = (file: string) => (file.startsWith(os.homedir()) ? `~${file.slice(os.homedir().length)}` : file);

type KeyCheck = { ok: true } | { ok: false; rejected: boolean; message: string };

/** A zero-timeout poll without an offset reads nothing and tells us whether the key works. */
async function checkKey(token: string, baseUrl: string | undefined): Promise<KeyCheck> {
  const client = new WhatsAppClient({ token, ...(baseUrl ? { baseUrl } : {}), maxRetries: 1 });
  try {
    await client.getUpdates({ timeoutSeconds: 0, limit: 1 });
    return { ok: true };
  } catch (e) {
    if (e instanceof WhatsAppApiError) {
      if (e.status === 409 || e.code === WhatsAppErrorCode.PollReplaced) return { ok: true }; // key works; another process is polling
      if (e.status === 401 || (e.status === 400 && e.code === WhatsAppErrorCode.InvalidParameterOrToken)) {
        return { ok: false, rejected: true, message: 'WhatsApp rejected that key. Copy it again, or regenerate it in the agent settings.' };
      }
    }
    return { ok: false, rejected: false, message: `Could not reach WhatsApp to check the key: ${(e as Error).message}` };
  }
}

interface Progress {
  start(msg: string): void;
  stop(msg: string): void;
  error(msg: string): void;
}

/** Animated spinner in a terminal; one plain line per step in scripts and CI logs. */
let progress: () => Progress = () => p.spinner();
const plainProgress = (): Progress => ({ start() {}, stop: (m) => p.log.success(m), error: (m) => p.log.error(m) });

/** Returns the process exit code. */
export async function runSetup(o: SetupOptions): Promise<number> {
  progress = o.interactive ? () => p.spinner() : plainProgress;
  try {
    return await setup(o);
  } catch (e) {
    if (e instanceof Cancelled) {
      p.cancel('Setup cancelled. Nothing else was changed.');
      return 130;
    }
    throw e;
  }
}

async function setup(o: SetupOptions): Promise<number> {
  const env = o.env ?? process.env;
  const stateDir = resolveStateDir(env);
  const baseUrl = env.WHATSAPP_API_BASE_URL?.trim() || undefined;

  p.intro(`${SERVER_NAME} setup`);

  // ---- 1. API key -------------------------------------------------------
  const keychain = o.insecureStorage ? undefined : systemKeychain(env);
  let existing: ReturnType<typeof resolveToken>;
  try {
    existing = resolveToken(env, stateDir, systemKeychain(env));
  } catch (e) {
    p.log.error((e as Error).message);
    return 2;
  }
  let token = existing?.token;
  if (o.interactive && existing) {
    const from = existing.source === 'file' ? tilde(existing.where) : existing.where;
    const keep = answer(await p.confirm({ message: `Use the API key from ${from} (ends in ${existing.token.slice(-4)})?`, initialValue: true }));
    if (!keep) token = undefined;
  }
  for (;;) {
    if (!token) {
      if (!o.interactive) {
        p.log.error(`No API key. Set WHATSAPP_API_TOKEN, or run \`npx -y ${SERVER_NAME} setup\` in a terminal.`);
        return 2;
      }
      token = answer(
        await p.password({
          message: `Paste your WhatsApp agent API key (${KEY_HELP})`,
          mask: '•',
          validate: (v) => (v?.trim() ? undefined : 'The API key is required.'),
        }),
      ).trim();
    }
    const spin = progress();
    spin.start('Checking the key with WhatsApp');
    const check = await checkKey(token, baseUrl);
    if (check.ok) {
      spin.stop('API key accepted');
      break;
    }
    spin.error(check.message);
    if (!o.interactive) return check.rejected ? 2 : 1;
    if (!check.rejected) {
      const retry = answer(await p.confirm({ message: 'Try again?', initialValue: true }));
      if (!retry) return 1;
      continue;
    }
    token = undefined;
  }
  if (!token) return 1; // unreachable: the loop only exits with a verified key
  const stored = storeToken(stateDir, token, keychain, o.insecureStorage ? '--insecure-storage' : 'no system keychain available');
  if (stored.location === 'keychain') {
    p.log.success(`Saved the key in your ${stored.where}. Agent configs won't contain it.`);
  } else {
    p.log.success(`Saved the key to ${tilde(stored.where)} (readable only by you; ${stored.fallbackReason}). Agent configs won't contain it.`);
  }

  // ---- 2. Pair the phone ---------------------------------------------------
  const config = loadConfig({ ...env, WHATSAPP_API_TOKEN: token }, process.cwd(), { keychain: null });
  const deps = await createDeps(config, silentLogger, { allowAllSenders: true });
  const already = pairedSenders(deps);
  let pair = false;
  if (o.skipPair) {
    pair = false;
  } else if (!o.interactive) {
    if (!already.length) p.log.warn(`No phone paired yet. Run \`npx -y ${SERVER_NAME} pair\` in a terminal.`);
  } else if (already.length) {
    const names = already.map((s) => s.name ?? 'your account').join(', ');
    pair = answer(await p.confirm({ message: `Already paired with ${names}. Pair another WhatsApp account?`, initialValue: false }));
  } else {
    pair = answer(
      await p.confirm({ message: 'Pair your phone now? Only paired WhatsApp accounts can reach your agents.', initialValue: true }),
    );
  }
  if (pair) {
    const code = newPairingCode();
    p.note(`Send this code to your WhatsApp agent from your phone:\n\n    ${code}`, 'Pair your phone');
    const spin = progress();
    spin.start('Waiting for the code (up to 5 minutes)');
    try {
      const who = await waitForPairing(deps, code);
      spin.stop(`Paired with ${who.name ?? 'your WhatsApp account'}`);
    } catch (e) {
      spin.error((e as Error).message);
      p.log.warn(`You can pair later with \`npx -y ${SERVER_NAME} pair\`.`);
    }
  }

  // ---- 3. Choose agents ----------------------------------------------------
  const find = progress();
  find.start('Looking for installed agents');
  const all = await listClients({ preferNativeCli: o.preferNativeCli ?? true });
  const detectedCount = all.filter((c) => c.detected).length;
  find.stop(`Found ${detectedCount} installed agent${detectedCount === 1 ? '' : 's'}`);

  let chosen: ClientInfo[];
  if (o.clients?.length) {
    const unknown = o.clients.filter((c) => !isClientId(c));
    if (unknown.length) {
      p.log.error(`Unknown client: ${unknown.join(', ')}. Valid: ${getAgentTypes().join(', ')}`);
      return 2;
    }
    chosen = all.filter((c) => o.clients!.includes(c.id));
  } else if (o.interactive) {
    const picked = answer(
      await p.multiselect({
        message: 'Which agents should get WhatsApp? (space to toggle, enter to confirm)',
        options: all.map((c) => ({ value: c.id, label: c.label, ...(c.detected ? { hint: 'installed' } : {}) })),
        initialValues: all.filter((c) => c.detected).map((c) => c.id),
        required: false,
        maxItems: 12,
      }),
    );
    chosen = all.filter((c) => picked.includes(c.id));
  } else {
    p.log.error(`Choose agents with --client (repeatable), e.g. --client claude-code --client codex. Valid: ${getAgentTypes().join(', ')}`);
    return 2;
  }

  if (!chosen.length) {
    p.outro(`No agents changed. Add the server by hand any time: ${DOCS}#setup-by-client`);
    return 0;
  }

  // ---- 4. Register ---------------------------------------------------------
  let failures = 0;
  for (const client of chosen) {
    const spin = progress();
    spin.start(`Adding to ${client.label}`);
    const r = await installInto(client);
    if (r.ok) spin.stop(`${client.label}: added (${r.detail.startsWith('/') ? tilde(r.detail) : r.detail})`);
    else {
      failures++;
      spin.error(`${client.label}: ${r.detail}`);
    }
  }

  p.note(
    [
      'Restart the agents you picked (open sessions do not load new MCP servers), then ask:',
      '',
      '    "Send me a WhatsApp message saying hi"',
      '',
      'Agents read your replies when they check for messages. To have replies pushed into',
      `an open Claude Code session instead: ${DOCS}#receiving-messages-pull-or-push`,
    ].join('\n'),
    'Next',
  );
  p.outro(failures ? `Done, but ${failures} agent${failures === 1 ? '' : 's'} could not be updated (see above).` : 'All set.');
  return failures ? 1 : 0;
}
