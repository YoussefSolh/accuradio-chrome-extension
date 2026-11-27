const { test, expect } = require('./fixtures');
const { rawSong, rawAd, send, stopServiceWorker } = require('./helpers');

const CHANNEL = { id: 'chan-1', andoid: 701, title: 'Twang', art: 'https://images.accuradio.com/tiles/default/1.jpg' };

async function hostPage(context, extensionId) {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  return page;
}
const state = (page) => send(page, { type: 'getState' });
const expectStatus = (page, status) =>
  expect.poll(async () => (await state(page)).status, { timeout: 10000 }).toBe(status);

test('idle before anything plays', async ({ api, context, extensionId }) => {
  const page = await hostPage(context, extensionId);
  expect(await state(page)).toMatchObject({ status: 'idle', channel: null, track: null, error: null });
  expect(api.unexpected).toEqual([]);
});

test('play loads the playlist, skips ads, plays first song; next advances; pause/resume', async ({ api, context, extensionId }) => {
  api.playlist = [rawAd(), rawSong('a'), rawAd(), rawSong('b'), rawSong('c')];
  const page = await hostPage(context, extensionId);
  await send(page, { type: 'play', channel: CHANNEL });
  await expectStatus(page, 'playing');
  const s = await state(page);
  expect(s.channel).toMatchObject({ id: 'chan-1', title: 'Twang' });
  expect(s.track).toMatchObject({ title: 'Song a', artist: 'Artist a' });

  await send(page, { type: 'next' });
  await expect.poll(async () => (await state(page)).track?.title).toBe('Song b');
  await expectStatus(page, 'playing');

  await send(page, { type: 'pause' });
  await expectStatus(page, 'paused');
  await send(page, { type: 'resume' });
  await expectStatus(page, 'playing');

  // Ad placeholders are never played: only song audio was requested.
  expect(api.audioRequests.length).toBeGreaterThan(0);
  expect(api.audioRequests.every((u) => u.includes('/stub/'))).toBe(true);
  expect(api.unexpected).toEqual([]);
});

test('a finished track advances to the next song on its own', async ({ api, context, extensionId }) => {
  api.audioSeconds = 2;
  let calls = 0;
  api.playlist = () => (calls++ ? [rawSong('later')] : [rawSong('a'), rawAd(), rawSong('b')]);
  const page = await hostPage(context, extensionId);
  await send(page, { type: 'play', channel: CHANNEL });
  await expect.poll(async () => (await state(page)).track?.title, { timeout: 10000 }).toBe('Song b');
  await expectStatus(page, 'playing');
});

test('a playlist of only ads ends in a readable error, not a stuck player', async ({ api, context, extensionId }) => {
  api.playlist = [rawAd(), rawAd()];
  const page = await hostPage(context, extensionId);
  await send(page, { type: 'play', channel: CHANNEL });
  await expectStatus(page, 'error');
  expect((await state(page)).error.message).toMatch(/\S/);
});

test('exceeded_daily_limits surfaces as an error and a later play still works', async ({ api, context, extensionId }) => {
  api.playlist = { status: 'error', reason: 'exceeded_daily_limits' };
  const page = await hostPage(context, extensionId);
  await send(page, { type: 'play', channel: CHANNEL });
  await expectStatus(page, 'error');
  const s = await state(page);
  expect(s.error.code).toBe('daily_limit');
  expect(s.error.message).toMatch(/daily/i);

  api.playlist = [rawSong('z')];
  await send(page, { type: 'play', channel: CHANNEL });
  await expectStatus(page, 'playing');
  expect((await state(page)).error).toBeNull();
});

test('service worker restart while audio plays: state recovers from the offscreen document', async ({ api, context, extensionId }) => {
  api.playlist = [rawSong('a'), rawSong('b')];
  const page = await hostPage(context, extensionId);
  await send(page, { type: 'play', channel: CHANNEL });
  await expectStatus(page, 'playing');

  await stopServiceWorker(context, page);

  const s = await state(page); // wakes a fresh worker
  expect(s.status).toBe('playing');
  expect(s.track.title).toBe('Song a');
  // Commands still work through the restarted worker.
  await send(page, { type: 'next' });
  await expect.poll(async () => (await state(page)).track?.title).toBe('Song b');
});
