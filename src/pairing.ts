import { randomInt } from 'node:crypto';
import type { MessageEntry } from './feed.js';
import type { ServerDeps } from './server.js';

export interface PairedSender {
  id: string;
  name: string | undefined;
}

export function newPairingCode(): string {
  return String(randomInt(100000, 1000000));
}

/**
 * Wait until someone sends `code` to the agent, then approve that sender.
 * `deps` must come from `createDeps(..., { allowAllSenders: true })` so the code can arrive.
 */
export function waitForPairing(deps: ServerDeps, code: string, timeoutMs = 5 * 60_000): Promise<PairedSender> {
  const { feed, store } = deps;
  return new Promise<PairedSender>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      feed.off('message', onMessage);
      void feed.stop().then(fn);
    };
    const onMessage = (e: MessageEntry) => {
      if (e.message.type !== 'text' || e.message.text?.body.trim() !== code) return;
      const id = e.message.from;
      void store
        .update((s) => {
          if (!s.pairedSenders.includes(id)) s.pairedSenders.push(id);
          s.lastSender = id;
        })
        .then(
          () => finish(() => resolve({ id, name: e.senderName })),
          (err: unknown) => finish(() => reject(err)),
        );
    };
    const timer = setTimeout(() => finish(() => reject(new Error('Timed out waiting for the pairing code.'))), timeoutMs);
    timer.unref();
    feed.on('message', onMessage);
    feed.start();
  });
}

/** Approved senders, with names when known. */
export function pairedSenders(deps: ServerDeps): PairedSender[] {
  const s = deps.store.get();
  return s.pairedSenders.map((id) => ({ id, name: s.contacts[id] }));
}
