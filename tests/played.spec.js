const { test, expect } = require('./fixtures');
const { rawSong, send, stopServiceWorker } = require('./helpers');

const CHANNEL = { id: 'chan-1', andoid: 701, title: 'Twang', art: 'https://images.accuradio.com/tiles/default/1.jpg' };
const OTHER = { id: 'chan-2', andoid: 702, title: 'Bluegrass', art: null };

async function hostPage(context, extensionId) {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  return page;
}
const played = (page) => page.evaluate(async () => (await chrome.storage.local.get('playedSongs')).playedSongs || []);
const waitPlayed = (page, n) => expect.poll(async () => (await played(page)).length, { timeout: 10000 }).toBe(n);

test('a track reaching playing is recorded once, with channel fields, newest first', async ({ api, context, extensionId }) => {
  api.playlist = [rawSong('a'), rawSong('b')];
  const page = await hostPage(context, extensionId);
  await send(page, { type: 'play', channel: CHANNEL });
  await waitPlayed(page, 1);
  // pause/resume re-fires 'playing' but must not re-record
  await send(page, { type: 'pause' });
  await send(page, { type: 'resume' });
  await send(page, { type: 'next' });
  await waitPlayed(page, 2);
  const h = await played(page);
  expect(h.map((e) => e.title)).toEqual(['Song b', 'Song a']);
  expect(h[1]).toMatchObject({
    channelId: 'chan-1', andoid: 701, channelTitle: 'Twang', channelArt: CHANNEL.art,
    title: 'Song a', artist: 'Artist a', artUrl: 'https://cdn.accuradio.com/static/images/covers300/covers/a-f/a.jpg',
  });
  expect(typeof h[1].playedAt).toBe('number');
  expect(h[0].playedAt).toBeGreaterThanOrEqual(h[1].playedAt);
});

test('consecutive duplicates (same channel, title, artist) are not re-added', async ({ api, context, extensionId }) => {
  api.playlist = [rawSong('a')];
  const page = await hostPage(context, extensionId);
  await send(page, { type: 'play', channel: CHANNEL });
  await waitPlayed(page, 1);
  await send(page, { type: 'play', channel: CHANNEL });
  await expect.poll(() => api.playlistRequests.length).toBe(2);
  await expect.poll(async () => (await send(page, { type: 'getState' })).status).toBe('playing');
  expect(await played(page)).toHaveLength(1);
  // the same song on another channel is a different entry
  await send(page, { type: 'play', channel: OTHER });
  await waitPlayed(page, 2);
});

test('played songs are capped at 50 entries, newest kept', async ({ api, context, extensionId }) => {
  api.playlist = [rawSong('new')];
  const page = await hostPage(context, extensionId);
  await page.evaluate(() => chrome.storage.local.set({
    playedSongs: Array.from({ length: 50 }, (_, i) => ({ channelId: 'c', andoid: 1, channelTitle: 'C', channelArt: null, title: `old ${i}`, artist: 'x', artUrl: null, playedAt: 1 })),
  }));
  await send(page, { type: 'play', channel: CHANNEL });
  await expect.poll(async () => (await played(page))[0]?.title).toBe('Song new');
  const h = await played(page);
  expect(h).toHaveLength(50);
  expect(h[49].title).toBe('old 48');
});

test('played songs are recorded while no popup is open', async ({ api, context, extensionId }) => {
  api.playlist = [rawSong('a')];
  const page = await hostPage(context, extensionId);
  await send(page, { type: 'play', channel: CHANNEL });
  await page.close();
  const again = await hostPage(context, extensionId);
  await waitPlayed(again, 1);
});

test('clearPlayed goes through the worker queue: a record sent just before it cannot resurrect entries', async ({ context, extensionId }) => {
  const page = await hostPage(context, extensionId);
  const e = { channelId: 'c', andoid: 1, channelTitle: 'C', channelArt: null, title: 'T', artist: 'A', artUrl: null, playedAt: 1 };
  await page.evaluate((entry) => Promise.all([
    chrome.runtime.sendMessage({ type: 'record', entry }),
    chrome.runtime.sendMessage({ type: 'clearPlayed' }),
  ]), e);
  expect(await played(page)).toEqual([]);
  await page.evaluate((entry) => chrome.runtime.sendMessage({ type: 'record', entry }), e);
  expect(await played(page)).toHaveLength(1);
  await send(page, { type: 'clearPlayed' });
  expect(await played(page)).toEqual([]);
});

test('one-time migration moves the old history key into playedSongs and removes it', async ({ context, extensionId }) => {
  const page = await hostPage(context, extensionId);
  const old = { channelId: 'c', andoid: 1, channelTitle: 'C', channelArt: null, title: 'Legacy', artist: 'A', artUrl: null, playedAt: 1 };
  await page.evaluate((e) => chrome.storage.local.set({ history: [e] }), old);
  await stopServiceWorker(context, page); // the migration runs whenever the worker starts
  await send(page, { type: 'getState' });
  await expect.poll(() => page.evaluate(() => chrome.storage.local.get(['history', 'playedSongs']))).toEqual({ playedSongs: [old] });
});

test('migration never overwrites existing playedSongs', async ({ context, extensionId }) => {
  const page = await hostPage(context, extensionId);
  const mk = (title) => ({ channelId: 'c', andoid: 1, channelTitle: 'C', channelArt: null, title, artist: 'A', artUrl: null, playedAt: 1 });
  await page.evaluate(([a, b]) => chrome.storage.local.set({ history: [a], playedSongs: [b] }), [mk('Old'), mk('Current')]);
  await stopServiceWorker(context, page);
  await send(page, { type: 'getState' });
  await expect.poll(() => page.evaluate(() => chrome.storage.local.get(['history', 'playedSongs']))).toEqual({ playedSongs: [mk('Current')] });
});
