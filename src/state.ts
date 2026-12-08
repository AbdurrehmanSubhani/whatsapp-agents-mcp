import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { Mutex } from './whatsapp/rateLimiter.js';

const StateSchema = z.object({
  version: z.literal(1),
  /** next_offset from the last successful poll; null until the first poll. */
  offset: z.number().int().nullable(),
  /** Unix seconds when this agent was first polled; used for WHATSAPP_START_FROM=new. */
  startedAt: z.number().int(),
  /** Local, monotonic sequence number handed to clients as a cursor. */
  lastSeq: z.number().int(),
  seenIds: z.array(z.string()),
  /** Senders approved with `whatsapp-agents-mcp pair`. */
  pairedSenders: z.array(z.string()),
  /** Most recent approved sender: the default recipient for sends. */
  lastSender: z.string().optional(),
  /** Profile names accumulated across polls (the manual says not to rely on one response). */
  contacts: z.record(z.string(), z.string()),
});
export type State = z.infer<typeof StateSchema>;

const SEEN_KEEP = 1000;

/** JSON state persisted per agent token, written atomically with owner-only permissions. */
export class StateStore {
  private readonly lock = new Mutex();
  private constructor(
    readonly file: string,
    private state: State,
  ) {}

  static async open(dir: string, token: string, now = () => Math.floor(Date.now() / 1000)): Promise<StateStore> {
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    // Never write the token itself; a short hash keys the file so several agents can coexist.
    const key = createHash('sha256').update(token).digest('hex').slice(0, 12);
    const file = path.join(dir, `agent-${key}.json`);
    let state: State;
    try {
      state = StateSchema.parse(JSON.parse(await fs.readFile(file, 'utf8')));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
        // Corrupt or incompatible: keep a copy for inspection, start clean.
        await fs.rename(file, `${file}.corrupt-${Date.now()}`).catch(() => {});
      }
      state = { version: 1, offset: null, startedAt: now(), lastSeq: 0, seenIds: [], pairedSenders: [], contacts: {} };
    }
    const store = new StateStore(file, state);
    await store.update(() => {});
    return store;
  }

  get(): Readonly<State> {
    return this.state;
  }

  /**
   * Apply a mutation and persist it. Writes are serialized within this process. Another process
   * (`pair` while a server runs) may have approved senders since we loaded the file, so those are
   * merged in first: otherwise this write would erase them.
   */
  update(mutate: (s: State) => void): Promise<void> {
    return this.lock.run(async () => {
      await this.mergeFromDisk();
      mutate(this.state);
      if (this.state.seenIds.length > SEEN_KEEP) this.state.seenIds = this.state.seenIds.slice(-SEEN_KEEP);
      const tmp = `${this.file}.${process.pid}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(this.state, null, 2), { mode: 0o600 });
      await fs.rename(tmp, this.file);
    });
  }

  /** Union in approvals and contact names saved by other processes. Offsets stay ours. */
  private async mergeFromDisk(): Promise<void> {
    let disk: State;
    try {
      disk = StateSchema.parse(JSON.parse(await fs.readFile(this.file, 'utf8')));
    } catch {
      return; // missing or unreadable: our copy is the only one
    }
    for (const id of disk.pairedSenders) if (!this.state.pairedSenders.includes(id)) this.state.pairedSenders.push(id);
    this.state.contacts = { ...disk.contacts, ...this.state.contacts };
  }
}
