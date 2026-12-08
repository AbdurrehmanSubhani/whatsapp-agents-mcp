import { afterEach, describe, expect, it } from 'vitest';
import { StateStore } from '../src/state.js';
import { makeHarness, type Harness } from './helpers/setup.js';

let h: Harness;
afterEach(async () => h?.cleanup());

describe('UpdateFeed', () => {
  it('starts at offset 0 and skips backlog older than the first run (startFrom=new)', async () => {
    h = await makeHarness();
    h.fake.pushText('old', { timestamp: 1 });
    h.fake.pushText('new');
    await h.deps.feed.pollOnce(0);
    expect(h.fake.polls[0]).toBe(0);
    const r = h.deps.feed.read(undefined, 50, false);
    expect(r.entries.map((e) => (e.kind === 'message' ? e.message.text?.body : ''))).toEqual(['new']);
    expect(h.deps.store.get().offset).toBe(2);
  });

  it('replays retained backlog with startFrom=all', async () => {
    h = await makeHarness({ WHATSAPP_START_FROM: 'all' });
    h.fake.pushText('old', { timestamp: 1 });
    await h.deps.feed.pollOnce(0);
    expect(h.deps.feed.read(undefined, 50, false).entries).toHaveLength(1);
  });

  it('withholds messages from unapproved senders', async () => {
    h = await makeHarness();
    const withheld: string[] = [];
    h.deps.feed.on('withheld', (w) => withheld.push(w.from));
    h.fake.pushText('spam', { from: 'user:999' });
    h.fake.pushText('mine');
    await h.deps.feed.pollOnce(0);
    const r = h.deps.feed.read(undefined, 50, false);
    expect(r.entries).toHaveLength(1);
    expect(r.withheld).toEqual({ count: 1, senders: ['user:999'] });
    expect(withheld).toEqual(['user:999']);
  });

  it('de-duplicates messages it has already seen', async () => {
    h = await makeHarness();
    h.fake.pushText('once');
    await h.deps.feed.pollOnce(0);
    await h.deps.store.update((s) => {
      s.offset = 0; // simulate re-reading the same offset
    });
    await h.deps.feed.pollOnce(0);
    expect(h.deps.feed.read(undefined, 50, false).entries).toHaveLength(1);
  });

  it('pages with cursors and includes statuses on request', async () => {
    h = await makeHarness();
    h.fake.pushText('a');
    h.fake.pushText('b');
    h.fake.pushStatus('wamid.OUT1', 'read');
    await h.deps.feed.pollOnce(0);
    const first = h.deps.feed.read(undefined, 1, true);
    expect(first.entries).toHaveLength(1);
    const second = h.deps.feed.read(first.nextCursor, 50, true);
    expect(second.entries.map((e) => e.kind)).toEqual(['message', 'status']);
    expect(h.deps.feed.read(second.nextCursor, 50, true).entries).toHaveLength(0);
  });

  it('persists offset, contacts and last sender across restarts', async () => {
    h = await makeHarness();
    h.fake.pushText('hi');
    await h.deps.feed.pollOnce(0);
    const reopened = await StateStore.open(h.deps.config.stateDir, h.fake.token);
    expect(reopened.get()).toMatchObject({ offset: 1, lastSender: h.fake.creator, contacts: { [h.fake.creator]: 'Alex' } });
  });

  it('keeps a sender paired by another process (e.g. `pair` while the server runs)', async () => {
    h = await makeHarness({ WHATSAPP_ALLOWED_SENDERS: '' });
    // `pair` runs in its own process with its own StateStore on the same file.
    const pairProcess = await StateStore.open(h.deps.config.stateDir, h.fake.token);
    await pairProcess.update((s) => {
      s.pairedSenders.push(h.fake.creator);
    });

    h.fake.pushText('after pairing');
    await h.deps.feed.pollOnce(0);

    // The running server lets the new sender through without a restart...
    expect(h.deps.feed.read(undefined, 50, false).entries).toHaveLength(1);
    // ...and its own write did not erase the pairing on disk.
    const onDisk = await StateStore.open(h.deps.config.stateDir, h.fake.token);
    expect(onDisk.get().pairedSenders).toEqual([h.fake.creator]);
  });

  it('delivers to waiters while polling in the background', async () => {
    h = await makeHarness();
    h.fake.emptyPollHoldMs = 200;
    h.deps.feed.start();
    const got = h.deps.feed.waitForNew(h.deps.feed.cursor, 3000);
    setTimeout(() => h.fake.pushText('live'), 50);
    expect(await got).toBe(true);
    await h.deps.feed.stop();
  });
});
