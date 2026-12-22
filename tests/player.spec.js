const { test, expect } = require('./fixtures');
const { rawSong, rawAd, send, stopServiceWorker, evaluateOffscreen, SECONDARY_BASE } = require('./helpers');

const CHANNEL = { id: 'chan-1', andoid: 701, title: 'Twang', art: 'https://images.accuradio.com/tiles/default/1.jpg' };

async function hostPage(context, extensionId) {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  return page;
}
const state = (page) => send(page, { type: 'getState' });
const expectStatus = (page, status) =>
  expect.poll(async () => (await state(page)).status, { timeout: 10000 }).toBe(status);
const lastPlayback = (page) => page.evaluate(async () => (await chrome.storage.session.get('lastPlayback')).lastPlayback);

async function closeOffscreen(context) {
  const [worker] = context.serviceWorkers();
  await worker.evaluate(() => chrome.offscreen.closeDocument());
}

test('the popup restores paused playback after the offscreen document closes', async ({ api, context, extensionId }) => {
  api.playlist = [rawSong('a')];
  const page = await hostPage(context, extensionId);
  await send(page, { type: 'play', channel: CHANNEL });
  await expectStatus(page, 'playing');
  const { track } = await state(page);
  expect(await lastPlayback(page)).toEqual({ channel: CHANNEL, track });
  await evaluateOffscreen(page, 'audio.pause()');
  await expectStatus(page, 'paused');
  await closeOffscreen(context);

  const popup = await hostPage(context, extensionId);
  await expect(popup.locator('#now-playing')).toContainText('Twang');
  await expect(popup.locator('#now-playing')).toContainText('Song a');
  const play = popup.getByRole('button', { name: 'Play', exact: true });
  await expect(play).toBeEnabled();
  expect(await state(popup)).toMatchObject({ status: 'paused', channel: CHANNEL, track, error: null });
  await play.click();
  await expectStatus(popup, 'playing');
  expect((await state(popup)).track).toEqual(track);
  expect(api.playlistRequests).toHaveLength(1);

  await popup.getByRole('button', { name: 'Stop', exact: true }).click();
  await expectStatus(popup, 'idle');
  await closeOffscreen(context);
  expect(await state(popup)).toMatchObject({ status: 'idle', channel: null, track: null });
  await expect(popup.locator('#now-playing')).toContainText('Nothing playing');
  expect(await lastPlayback(popup)).toBeUndefined();
  expect(api.unexpected).toEqual([]);
});

test('saved playback survives a worker restart and Next fetches a fresh playlist', async ({ api, context, extensionId }) => {
  api.playlist = [rawSong('a'), rawSong('queued')];
  const page = await hostPage(context, extensionId);
  await send(page, { type: 'play', channel: CHANNEL });
  await expectStatus(page, 'playing');
  await send(page, { type: 'pause' });
  await closeOffscreen(context);
  await stopServiceWorker(context, page);

  const paused = { status: 'paused', channel: CHANNEL, track: { title: 'Song a' }, error: null };
  expect(await state(page)).toMatchObject(paused);
  expect(await send(page, { type: 'pause' })).toMatchObject(paused);
  expect(await send(page, { type: 'volume', value: 0.4 })).toMatchObject({ ...paused, volume: 0.4, muted: false });
  expect(await send(page, { type: 'mute', muted: true })).toMatchObject({ ...paused, volume: 0.4, muted: true });
  const [worker] = context.serviceWorkers();
  expect(await worker.evaluate(() => chrome.offscreen.hasDocument())).toBe(false);

  api.playlist = [rawSong('fresh')];
  await send(page, { type: 'next' });
  await expectStatus(page, 'playing');
  expect(await state(page)).toMatchObject({
    channel: CHANNEL, track: { title: 'Song fresh' }, volume: 0.4, muted: true,
  });
  expect(api.playlistRequests).toHaveLength(2);
  await send(page, { type: 'pause' });
  await closeOffscreen(context);
  expect(await send(page, { type: 'stop' })).toMatchObject({ status: 'idle', channel: null, track: null });
  expect(await lastPlayback(page)).toBeUndefined();
  expect(await worker.evaluate(() => chrome.offscreen.hasDocument())).toBe(false);
  expect(api.unexpected).toEqual([]);
});

test('a last track left in local storage by an older version is removed, not restored', async ({ api, context, extensionId }) => {
  const page = await hostPage(context, extensionId);
  await state(page);
  const track = { title: 'Old', artist: 'A', audioUrl: 'https://cdn.accuradio.com/old.m4a' };
  await page.evaluate((v) => chrome.storage.local.set({ lastPlayback: v }), { channel: CHANNEL, track });
  await stopServiceWorker(context, page);
  expect(await state(page)).toMatchObject({ status: 'idle', channel: null, track: null });
  await expect.poll(() => page.evaluate(() => chrome.storage.local.get('lastPlayback'))).toEqual({});
  expect(api.unexpected).toEqual([]);
});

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
  // Song a is short; song b is long, so once the 'ended' event moves us to b it stays on b for the
  // rest of the test. No wait depends on a narrow timing window.
  api.audioSeconds = (url) => (url.includes('/stub/a.m4a') ? 1 : 60);
  api.playlist = [rawSong('a'), rawAd(), rawSong('b')];
  const page = await hostPage(context, extensionId);
  await send(page, { type: 'play', channel: CHANNEL });
  await expect.poll(async () => (await state(page)).track?.title, { timeout: 15000 }).toBe('Song b');
  await expectStatus(page, 'playing');
  expect(await state(page)).toMatchObject({ track: { title: 'Song b' }, status: 'playing' });
  expect(api.playlistRequests).toHaveLength(1);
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

test('idle state carries the default volume', async ({ context, extensionId }) => {
  const page = await hostPage(context, extensionId);
  expect(await state(page)).toMatchObject({ volume: 0.7, muted: false });
});

test('volume and mute commands update the audio element, state and storage', async ({ api, context, extensionId }) => {
  api.playlist = [rawSong('a')];
  const page = await hostPage(context, extensionId);
  await send(page, { type: 'play', channel: CHANNEL });
  await expectStatus(page, 'playing');

  expect(await send(page, { type: 'volume', value: 0.4 })).toMatchObject({ volume: 0.4, muted: false });
  expect(await state(page)).toMatchObject({ volume: 0.4, muted: false });
  expect(await send(page, { type: 'mute', muted: true })).toMatchObject({ volume: 0.4, muted: true });
  expect(await send(page, { type: 'mute', muted: false })).toMatchObject({ volume: 0.4, muted: false });

  // Raising the volume while muted unmutes; out-of-range values are clamped.
  await send(page, { type: 'mute', muted: true });
  expect(await send(page, { type: 'volume', value: 0.7 })).toMatchObject({ volume: 0.7, muted: false });
  expect(await send(page, { type: 'volume', value: 5 })).toMatchObject({ volume: 1 });
  expect(await send(page, { type: 'volume', value: -1 })).toMatchObject({ volume: 0 });
  await send(page, { type: 'volume', value: 0.4 });

  const stored = await page.evaluate(() => chrome.storage.local.get('volume'));
  expect(stored.volume).toBe(0.4);
  expect(api.unexpected).toEqual([]);
});

test('the persisted volume is restored when the player starts', async ({ api, context, extensionId }) => {
  api.playlist = [rawSong('a')];
  const page = await hostPage(context, extensionId);
  await page.evaluate(() => chrome.storage.local.set({ volume: 0.3 }));
  await send(page, { type: 'play', channel: CHANNEL });
  await expectStatus(page, 'playing');
  expect(await state(page)).toMatchObject({ volume: 0.3, muted: false });
});

test('volume and mute survive a service worker restart', async ({ api, context, extensionId }) => {
  api.playlist = [rawSong('a')];
  const page = await hostPage(context, extensionId);
  await send(page, { type: 'play', channel: CHANNEL });
  await expectStatus(page, 'playing');
  await send(page, { type: 'volume', value: 0.5 });
  await send(page, { type: 'mute', muted: true });
  await stopServiceWorker(context, page);
  expect(await state(page)).toMatchObject({ volume: 0.5, muted: true });
});

test('switching channel keeps the mute setting', async ({ api, context, extensionId }) => {
  api.playlist = [rawSong('a')];
  const page = await hostPage(context, extensionId);
  await send(page, { type: 'play', channel: CHANNEL });
  await expectStatus(page, 'playing');
  await send(page, { type: 'mute', muted: true });
  await send(page, { type: 'play', channel: { ...CHANNEL, id: 'chan-2', title: 'Other' } });
  await expectStatus(page, 'playing');
  expect(await state(page)).toMatchObject({ muted: true });
});

test('stopServiceWorker stops the extension worker instance itself and reports it', async ({ context, extensionId }) => {
  const page = await hostPage(context, extensionId);
  const stopped = await stopServiceWorker(context, page);
  expect(stopped).toMatchObject({
    scriptURL: `chrome-extension://${extensionId}/background.js`,
    runningStatus: 'stopped',
  });
  expect(await state(page)).toMatchObject({ status: 'idle' }); // the next message wakes it again
});

const OTHER = { id: 'chan-2', andoid: 702, title: 'Bluegrass', art: null };

// ---- review fixes: pause/resume while loading ----
test('pause during the playlist fetch holds playback until resume (fetch completion must not start it)', async ({ api, context, extensionId }) => {
  api.playlistDelay = 700;
  api.playlist = [rawSong('a')];
  const page = await hostPage(context, extensionId);
  await send(page, { type: 'play', channel: CHANNEL });
  expect(await send(page, { type: 'pause' })).toMatchObject({ status: 'paused' });
  await expect.poll(() => api.playlistResponses, { timeout: 10000 }).toBe(1);
  await page.waitForTimeout(800); // let any wrongly started playback surface
  expect(await state(page)).toMatchObject({ status: 'paused', track: { title: 'Song a' } });
  await send(page, { type: 'resume' });
  await expectStatus(page, 'playing');
  expect(await state(page)).toMatchObject({ channel: { id: 'chan-1' }, track: { title: 'Song a' } });
});

test('resume before the new channel playlist arrives plays the new channel, never the previous one', async ({ api, context, extensionId }) => {
  api.playlist = (pathname) => (pathname.includes('chan-2') ? [rawSong('other')] : [rawSong('first')]);
  const page = await hostPage(context, extensionId);
  await send(page, { type: 'play', channel: CHANNEL });
  await expectStatus(page, 'playing');
  api.playlistDelay = 700;
  await send(page, { type: 'play', channel: OTHER });
  await send(page, { type: 'pause' });
  await send(page, { type: 'resume' });
  const seen = [];
  const deadline = Date.now() + 10000;
  for (;;) {
    const s = await state(page);
    seen.push(`${s.status}|${s.channel?.id}|${s.track?.title}`);
    if (s.status === 'playing' && s.track?.title === 'Song other') break;
    if (Date.now() > deadline) throw new Error(`never reached Song other: ${[...new Set(seen)].join(', ')}`);
    await page.waitForTimeout(40);
  }
  expect(seen.filter((x) => x.startsWith('playing') && !x.endsWith('Song other'))).toEqual([]);
});

test('Next while paused plays the next track from a clean source', async ({ api, context, extensionId }) => {
  api.playlist = [rawSong('a'), rawSong('b')];
  const page = await hostPage(context, extensionId);
  await send(page, { type: 'play', channel: CHANNEL });
  await expectStatus(page, 'playing');
  await send(page, { type: 'pause' });
  await expectStatus(page, 'paused');
  await send(page, { type: 'next' });
  await expect.poll(async () => (await state(page)).track?.title).toBe('Song b');
  await expectStatus(page, 'playing');
});

test('a pause right after play is not undone by a late playing event', async ({ api, context, extensionId }) => {
  api.playlist = [rawSong('a')];
  const page = await hostPage(context, extensionId);
  for (let i = 0; i < 6; i++) {
    await send(page, { type: 'play', channel: CHANNEL });
    await send(page, { type: 'pause' });
    await page.waitForTimeout(250);
    expect(await state(page), `iteration ${i}`).toMatchObject({ status: 'paused' });
  }
});

test('a finished track triggers exactly one follow-up playlist fetch', async ({ api, context, extensionId }) => {
  api.audioSeconds = (url) => (url.includes('/stub/a.m4a') ? 1 : 60);
  api.playlistDelay = 600;
  let calls = 0;
  api.playlist = () => (calls++ ? [rawSong('b')] : [rawSong('a')]);
  const page = await hostPage(context, extensionId);
  await send(page, { type: 'play', channel: CHANNEL });
  await expect.poll(async () => (await state(page)).track?.title, { timeout: 15000 }).toBe('Song b');
  await expectStatus(page, 'playing');
  await page.waitForTimeout(1000); // a duplicate ended event would have fetched a third playlist by now
  expect(api.playlistRequests).toHaveLength(2);
});

// ---- review fixes: ordering and failures in the service worker ----
test('play and pause sent back to back while the offscreen document is being created are applied in order', async ({ api, context, extensionId }) => {
  api.playlist = [rawSong('a')];
  const page = await hostPage(context, extensionId);
  await page.evaluate((channel) => Promise.all([
    chrome.runtime.sendMessage({ type: 'play', channel }),
    chrome.runtime.sendMessage({ type: 'pause' }),
  ]), CHANNEL);
  await expectStatus(page, 'paused');
  expect((await state(page)).channel).toMatchObject({ id: 'chan-1' });
});

test('two plays sent concurrently: the last one wins', async ({ api, context, extensionId }) => {
  api.playlist = (pathname) => (pathname.includes('chan-2') ? [rawSong('other')] : [rawSong('first')]);
  const page = await hostPage(context, extensionId);
  await page.evaluate(([a, b]) => Promise.all([
    chrome.runtime.sendMessage({ type: 'play', channel: a }),
    chrome.runtime.sendMessage({ type: 'play', channel: b }),
  ]), [CHANNEL, OTHER]);
  await expect.poll(async () => (await state(page)).track?.title, { timeout: 10000 }).toBe('Song other');
  expect((await state(page)).channel.id).toBe('chan-2');
});

test('a failure to create the offscreen document returns a readable error state, not idle', async ({ api, context, extensionId }) => {
  const page = await hostPage(context, extensionId);
  await send(page, { type: 'getState' }); // make sure the worker is awake
  const [worker] = context.serviceWorkers();
  await worker.evaluate(() => { chrome.offscreen.createDocument = () => Promise.reject(new Error('boom')); });
  const response = await send(page, { type: 'play', channel: CHANNEL });
  expect(response.status).toBe('error');
  expect(response.error.message).toMatch(/could not start/i);
  expect(api.unexpected).toEqual([]);
});

// ---- review fixes: message validation ----
test('malformed commands are ignored and answered with the current state', async ({ api, context, extensionId }) => {
  api.playlist = [rawSong('a')];
  const page = await hostPage(context, extensionId);
  expect(await send(page, { type: 'play', channel: {} })).toMatchObject({ status: 'idle' });
  expect(await send(page, { type: 'play', channel: { id: 'x', andoid: 1, title: 'T', art: 'javascript:alert(1)' } })).toMatchObject({ status: 'idle' });
  expect(api.playlistRequests).toEqual([]);

  await send(page, { type: 'play', channel: CHANNEL });
  await expectStatus(page, 'playing');
  await send(page, { type: 'volume', value: 0.6 });
  expect(await send(page, { type: 'volume', value: 'loud' })).toMatchObject({ volume: 0.6 });
  expect(await send(page, { type: 'mute', muted: 'yes' })).toMatchObject({ muted: false });

  const seeded = { channelId: 'c1', andoid: 1, channelTitle: 'Seed', channelArt: null, title: 'Seeded', artist: 'A', artUrl: null, playedAt: 1 };
  await page.evaluate(async (entry) => chrome.storage.local.set({ playedSongs: [entry] }), seeded);
  await send(page, { type: 'record', entry: { title: 'bogus' } });
  await send(page, { type: 'getState' }); // a round trip through the worker queue
  const stored = await page.evaluate(async () => (await chrome.storage.local.get('playedSongs')).playedSongs || []);
  expect(stored).toEqual([seeded]);
});

// ---- review fixes: secondary CDN ----
test('a primary CDN failure retries the same track from the secondary CDN before counting a failure', async ({ api, context, extensionId }) => {
  api.failAudio = (url) => url.includes('/stub/a.m4a');
  api.playlist = [rawSong('a', { secondary: SECONDARY_BASE })];
  const page = await hostPage(context, extensionId);
  await send(page, { type: 'play', channel: CHANNEL });
  await expectStatus(page, 'playing');
  expect(await state(page)).toMatchObject({ track: { title: 'Song a' }, error: null });
  expect(api.audioRequests).toHaveLength(1);
  expect(api.secondaryRequests).toHaveLength(1);
  expect(api.playlistRequests).toHaveLength(1);
});

test('an untrusted playlist CDN host is not requested; the default CDN is used instead', async ({ api, context, extensionId }) => {
  api.playlist = [rawSong('a', { primary: 'https://evil.example/', secondary: 'http://evil.example/' })];
  const page = await hostPage(context, extensionId);
  await send(page, { type: 'play', channel: CHANNEL });
  await expectStatus(page, 'playing');
  expect(api.audioRequests.length).toBeGreaterThan(0);
  expect(api.unexpected).toEqual([]);
});

test('volume defaults to 0.7 on a fresh profile, including after the first play', async ({ api, context, extensionId }) => {
  api.playlist = [rawSong('a')];
  const page = await hostPage(context, extensionId);
  expect((await state(page)).volume).toBe(0.7);
  await send(page, { type: 'play', channel: CHANNEL });
  await expectStatus(page, 'playing');
  expect(await state(page)).toMatchObject({ volume: 0.7, muted: false });
});

test('a stored volume of 1.0 or 0 is restored as chosen (not replaced by the default)', async ({ api, context, extensionId }) => {
  api.playlist = [rawSong('a')];
  const page = await hostPage(context, extensionId);
  for (const stored of [1, 0]) {
    await page.evaluate((v) => chrome.storage.local.set({ volume: v }), stored);
    if (stored === 1) expect((await state(page)).volume).toBe(1); // idle snapshot (no player yet)
    await send(page, { type: 'play', channel: CHANNEL });
    await expectStatus(page, 'playing');
    expect((await state(page)).volume).toBe(stored);
  }
});
