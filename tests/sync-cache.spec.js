const { test, expect } = require('./fixtures');
const { rawChannel, rawSong, send, openBrowse, evaluateOffscreen } = require('./helpers');

const CHANNEL = { id: 'chan-1', andoid: 701, title: 'Stub channel' };
const offscreenCount = (page) => page.evaluate(async () => (await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })).length);

async function openPopup(context, extensionId) {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  return page;
}

test('idle player precedes the keyboard-operable browse area, collapsed on each open', async ({ context, extensionId }) => {
  const page = await openPopup(context, extensionId);
  const browse = page.locator('#btn-browse');
  await expect(page.locator('#np-title')).toHaveText('Nothing playing');
  await expect(page.locator('#btn-playpause')).toBeDisabled();
  await expect(page.locator('#btn-next')).toBeDisabled();
  await page.locator('#btn-mute').click();
  await expect(page.locator('#btn-mute')).toHaveAccessibleName('Unmute');
  await expect(page.locator('#volume')).toBeEnabled();
  await expect(page.locator('#browse-panel')).toBeHidden();
  await expect(browse).toHaveAttribute('aria-expanded', 'false');
  expect(await page.locator('body').evaluate((body) => body.offsetHeight)).toBeLessThan(560);
  await browse.focus();
  await page.keyboard.press('Enter');
  await expect(browse).toHaveAccessibleName('Browse channels');
  await expect(browse).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#browse-panel')).toBeVisible();
  const player = await page.locator('#now-playing').boundingBox();
  const tabs = await page.getByRole('tablist').boundingBox();
  expect(player.y + player.height).toBeLessThanOrEqual(tabs.y);
  expect(await page.locator('body').evaluate((body) => body.offsetHeight)).toBe(560);
  await page.keyboard.press('Space');
  await expect(page.locator('#browse-panel')).toBeHidden();
  await openBrowse(page);
  await page.close();
  const reopened = await openPopup(context, extensionId);
  await expect(reopened.locator('#browse-panel')).toBeHidden();
  await expect(reopened.locator('#btn-browse')).toHaveAttribute('aria-expanded', 'false');
});

test('offscreen external play and pause synchronize the popup and Media Session, and Media Session Stop pauses and keeps the track', async ({ api, context, extensionId }) => {
  api.playlist = [rawSong('a'), rawSong('b')];
  const page = await openPopup(context, extensionId);
  await send(page, { type: 'play', channel: { id: 'chan-1', andoid: 701, title: 'Stub channel' } });
  await expect.poll(async () => (await send(page, { type: 'getState' })).status).toBe('playing');
  expect(await evaluateOffscreen(page, `(() => {
    const { metadata, playbackState } = navigator.mediaSession;
    return metadata && [metadata.title, metadata.artist, metadata.album, metadata.artwork[0].src, playbackState];
  })()`)).toEqual(['Song a', 'Artist a', 'AccuRadio · Stub channel', (await send(page, { type: 'getState' })).track.artUrl, 'playing']);
  await evaluateOffscreen(page, 'audio.pause()');
  await expect(page.locator('#btn-playpause')).toHaveAccessibleName('Play');
  expect(await evaluateOffscreen(page, 'navigator.mediaSession.playbackState')).toBe('paused');
  await evaluateOffscreen(page, 'audio.play()');
  await expect(page.locator('#btn-playpause')).toHaveAccessibleName('Pause');
  await send(page, { type: 'volume', value: 0.35 });
  await evaluateOffscreen(page, 'mediaActions.stop()');
  await expect(page.locator('#btn-playpause')).toHaveAccessibleName('Play');
  await expect(page.locator('#np-title')).toHaveText('Song a');
  expect(await send(page, { type: 'getState' })).toMatchObject({ status: 'paused', channel: { id: 'chan-1' }, track: { title: 'Song a' }, volume: 0.35 });
  expect(await evaluateOffscreen(page, '[audio.paused, navigator.mediaSession.playbackState]')).toEqual([true, 'paused']);
  await page.locator('#btn-stop').click();
  await expect(page.locator('#np-title')).toHaveText('Nothing playing');
  expect(await send(page, { type: 'getState' })).toMatchObject({ status: 'idle', channel: null, track: null, volume: 0.35 });
  expect(await evaluateOffscreen(page, '[audio.paused, audio.getAttribute("src"), queue.length, navigator.mediaSession.metadata, navigator.mediaSession.playbackState]'))
    .toEqual([true, null, 0, null, 'none']);
  await send(page, { type: 'play', channel: { id: 'chan-1', andoid: 701, title: 'Stub channel' } });
  await expect(page.locator('#np-title')).toHaveText('Song a');
  await page.locator('#btn-stop').click();
  await expect(page.locator('#np-title')).toHaveText('Nothing playing');
});

test('offscreen Media Session uses AccuRadio as the album for a history track without a channel', async ({ context, extensionId }) => {
  const page = await openPopup(context, extensionId);
  const track = {
    title: 'Direct song', artist: 'Direct artist', album: 'Direct album', year: 1977, duration: 200,
    audioUrl: 'https://d1qg6pckcqcdk0.cloudfront.net/stub/direct.m4a', secondaryUrl: null, artUrl: null,
  };
  await send(page, { type: 'playTrack', track });
  await expect.poll(() => send(page, { type: 'getState' })).toMatchObject({ status: 'playing', channel: null });
  expect(await evaluateOffscreen(page, 'navigator.mediaSession.metadata.album')).toBe('AccuRadio');
});

test('offscreen document title is AccuRadio', async ({ api, context, extensionId }) => {
  api.playlist = [rawSong('a')];
  const page = await openPopup(context, extensionId);
  await send(page, { type: 'play', channel: CHANNEL });
  await expect.poll(async () => (await send(page, { type: 'getState' })).status).toBe('playing');
  expect(await evaluateOffscreen(page, 'document.title')).toBe('AccuRadio');
});

for (const name of ['favorites', 'history']) {
  test(`${name} serves saved data before refresh, skips fresh requests and keeps the list on refresh failure`, async ({ api, context, extensionId }) => {
    api.loggedIn = true;
    const history = name === 'history';
    const list = history ? 'channelHistory' : 'favorites';
    const delay = history ? 'historyDelay' : 'favoritesDelay';
    const status = history ? 'channelHistoryStatus' : 'favoritesStatus';
    const requests = () => api.wwwRequests.filter(({ url }) => url.startsWith(history ? '/c/m/json/channel/' : '/c/m/json/favorites/')).length;
    const key = `cache:${name}`;
    api[list] = [rawChannel('Saved channel', 1)];
    async function open() {
      const page = await openPopup(context, extensionId);
      if (history) await expect(page.locator('#browse-panel')).toBeHidden();
      await openBrowse(page);
      if (!history) await page.locator('#tab-favorites').click();
      return page;
    }
    async function stale(page) {
      await page.evaluate(async (key) => {
        const { [key]: entry } = await chrome.storage.local.get(key);
        await chrome.storage.local.set({ [key]: { ...entry, fetchedAt: Date.now() - 180000 } });
      }, key);
      await page.close();
    }
    const cached = (page) => page.evaluate(async (key) => (await chrome.storage.local.get(key))[key], key);
    let page = await open();
    await expect(page.getByRole('button', { name: 'Saved channel' })).toBeVisible();
    await expect.poll(() => cached(page)).toMatchObject({ accountId: 'stub-a' });
    await page.close();
    api.userStatusDelay = 4000;
    page = await open();
    await expect(page.getByRole('button', { name: 'Saved channel' })).toBeVisible({ timeout: 1500 });
    await expect(page.locator('#status')).toHaveText('Signed in');
    api.userStatusDelay = 0;
    await page.waitForTimeout(500);
    expect(requests()).toBe(1);
    await stale(page);
    api[delay] = 4000;
    api[list] = [rawChannel('Updated channel', 2)];
    page = await open();
    await expect(page.getByRole('button', { name: 'Saved channel' })).toBeVisible({ timeout: 1500 });
    await expect(page.getByRole('button', { name: 'Updated channel' })).toBeVisible();
    await expect.poll(() => cached(page)).toMatchObject({ channels: [expect.objectContaining({ title: 'Updated channel' })] });
    await page.waitForTimeout(500);
    expect(requests()).toBe(2);
    await stale(page);
    api[status] = 500;
    page = await open();
    await expect(page.locator('#cache-note')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Updated channel' })).toBeVisible();
    await expect(page.locator(history ? '#history-error' : '#error-message')).toBeHidden();
    await expect.poll(requests).toBe(3);
    await page.waitForTimeout(500);
    expect(requests()).toBe(3);
  });
}

for (const delay of ['userStatusDelay', 'favoritesDelay']) {
  test(`saved favorites stay visible when ${delay === 'userStatusDelay' ? 'user status' : 'favorites'} times out`, async ({ api, context, extensionId }) => {
    api.loggedIn = true;
    api.favorites = [rawChannel('Saved channel', 1)];
    const stored = (page) => page.evaluate(async () => (await chrome.storage.local.get('cache:favorites'))['cache:favorites']);
    let page = await openPopup(context, extensionId);
    await expect.poll(() => stored(page)).toMatchObject({ accountId: 'stub-a' });
    await page.evaluate(async () => {
      const { 'cache:favorites': entry } = await chrome.storage.local.get('cache:favorites');
      await chrome.storage.local.set({ 'cache:favorites': { ...entry, fetchedAt: Date.now() - 180000 } });
    });
    const saved = await stored(page);
    await page.close();

    api[delay] = 30000;
    api.favorites = [rawChannel('Delayed channel', 2)];
    page = await openPopup(context, extensionId);
    await openBrowse(page);
    await page.locator('#tab-favorites').click();
    const channel = page.getByRole('button', { name: 'Saved channel' });
    const note = page.locator('#cache-note');
    await expect(channel).toBeVisible({ timeout: 1500 });
    await expect(note).toBeHidden();
    await expect(note).toHaveText('Showing saved list');
    await expect(note).toBeVisible({ timeout: 12000 });
    await expect(channel).toBeVisible();
    await expect(page.locator('#error-message')).toBeHidden();
    expect(await stored(page)).toEqual(saved);
  });
}

test('favorites shows a loading status until the first list arrives', async ({ api, context, extensionId }) => {
  api.loggedIn = true;
  api.favoritesDelay = 2500;
  api.favorites = [rawChannel('First channel', 1)];
  const page = await openPopup(context, extensionId);
  await openBrowse(page);
  await page.locator('#tab-favorites').click();
  await expect.poll(() => api.wwwRequests.some(({ url }) => url === '/c/m/json/favorites/')).toBe(true);
  const loading = page.getByRole('status').filter({ hasText: 'Loading…' });
  await expect(loading).toBeVisible();
  await expect(page.getByRole('button', { name: 'First channel' })).toBeVisible();
  await expect(loading).toBeHidden();
});

for (const logout of [true, false]) {
  test(`account ${logout ? 'logout' : 'change'} removes the old account lists`, async ({ api, context, extensionId }) => {
    api.loggedIn = true;
    const page = await openPopup(context, extensionId);
    await expect.poll(() => page.evaluate(() => chrome.storage.local.get('cache:favorites')))
      .toMatchObject({ 'cache:favorites': { accountId: 'stub-a' } });
    const keys = ['cache:favorites', 'cache:history'];
    await page.evaluate(async (keys) => {
      const entry = { fetchedAt: Date.now(), accountId: 'stub-a', channels: [{ id: 'private', title: 'Old list' }] };
      await chrome.storage.local.set(Object.fromEntries(keys.map((key) => [key, entry])));
    }, keys);
    await page.close();
    api.loggedIn = !logout;
    api.accountId = 'stub-b';
    api.userStatusDelay = 4000;
    api.favoritesDelay = 4000;
    const reopened = await openPopup(context, extensionId);
    await openBrowse(reopened);
    await reopened.locator('#tab-favorites').click();
    await expect(reopened.getByRole('button', { name: 'Old list' })).toBeVisible({ timeout: 1500 });
    await expect(reopened.locator('#status')).toHaveText(logout ? 'Signed out' : 'Signed in');
    await expect.poll(() => reopened.evaluate((keys) => chrome.storage.local.get(keys), keys)).toEqual({});
    await expect(reopened.getByRole('button', { name: 'Old list' })).toHaveCount(0);
  });
}

test('playing marks the saved history stale so the next open refetches it within the freshness window', async ({ api, context, extensionId }) => {
  api.loggedIn = true;
  api.channelHistory = [rawChannel('Saved channel', 1)];
  api.playlist = [rawSong('a')];
  const requests = () => api.wwwRequests.filter(({ url }) => url.startsWith('/c/m/json/channel/')).length;
  const cached = (page) => page.evaluate(async () => (await chrome.storage.local.get('cache:history'))['cache:history']);
  let page = await openPopup(context, extensionId);
  await openBrowse(page);
  await page.locator('#tab-history').click();
  await expect(page.getByRole('button', { name: 'Saved channel' })).toBeVisible();
  await expect.poll(() => cached(page)).toMatchObject({ accountId: 'stub-a' });
  expect((await cached(page)).stale).toBeFalsy();
  await send(page, { type: 'play', channel: CHANNEL });
  await expect.poll(async () => (await send(page, { type: 'getState' })).status).toBe('playing');
  await expect.poll(async () => (await cached(page)).stale).toBe(true);
  expect(await cached(page)).toMatchObject({ channels: [expect.objectContaining({ title: 'Saved channel' })] });
  await page.close();
  api.channelHistory = [rawChannel('Saved channel', 1), rawChannel('Fresh channel', 2)];
  page = await openPopup(context, extensionId);
  await openBrowse(page);
  await page.locator('#tab-history').click();
  await expect(page.getByRole('button', { name: 'Fresh channel' })).toBeVisible();
  expect(requests()).toBe(2);
  await expect.poll(async () => (await cached(page)).stale).toBeFalsy();
});

test('when the status check fails, the saved favorites of the last verified account are shown with the note', async ({ api, context, extensionId }) => {
  api.loggedIn = true;
  api.favorites = [rawChannel('Saved channel', 1)];
  const favoriteRequests = () => api.wwwRequests.filter(({ url }) => url.startsWith('/c/m/json/favorites/')).length;
  const stored = (page) => page.evaluate(() => chrome.storage.local.get(['lastAccountId', 'cache:favorites']));
  let page = await openPopup(context, extensionId);
  await openBrowse(page);
  await page.locator('#tab-favorites').click();
  await expect(page.getByRole('button', { name: 'Saved channel' })).toBeVisible();
  await expect.poll(async () => (await stored(page))['cache:favorites']).toMatchObject({ accountId: 'stub-a' });
  expect((await stored(page)).lastAccountId).toBe('stub-a');
  await page.close();
  api.userStatusStatus = 500;
  page = await openPopup(context, extensionId);
  await openBrowse(page);
  await page.locator('#tab-favorites').click();
  await expect(page.getByRole('button', { name: 'Saved channel' })).toBeVisible();
  await expect(page.locator('#cache-note')).toBeVisible();
  await page.waitForTimeout(500);
  expect(favoriteRequests()).toBe(1);
  expect((await stored(page)).lastAccountId).toBe('stub-a');
  await page.close();
  api.userStatusStatus = 200;
  api.loggedIn = false;
  page = await openPopup(context, extensionId);
  await expect(page.locator('#status')).toHaveText('Signed out');
  await expect.poll(() => stored(page)).toEqual({});
});

test('disabling a focused player control moves focus to a control that stays enabled', async ({ api, context, extensionId }) => {
  api.playlist = [rawSong('a')];
  const page = await openPopup(context, extensionId);
  await send(page, { type: 'play', channel: CHANNEL });
  await expect(page.locator('#btn-stop')).toBeEnabled();
  await page.locator('#btn-stop').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#btn-stop')).toBeDisabled();
  await expect(page.locator('#np-title')).toHaveText('Nothing playing');
  expect(await page.evaluate(() => document.activeElement.id)).toBe('btn-mute');
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => document.activeElement.tagName)).not.toBe('BODY');
});

test('mute and volume while idle never create an offscreen document and apply to the next play', async ({ api, context, extensionId }) => {
  api.playlist = [rawSong('a')];
  let page = await openPopup(context, extensionId);
  await page.locator('#btn-mute').click();
  await expect(page.locator('#btn-mute')).toHaveAccessibleName('Unmute');
  await page.locator('#volume').fill('40'); // raising the volume unmutes
  await expect(page.locator('#btn-mute')).toHaveAccessibleName('Mute');
  await page.locator('#btn-mute').click();
  await expect(page.locator('#btn-mute')).toHaveAccessibleName('Unmute');
  expect(await send(page, { type: 'getState' })).toMatchObject({ status: 'idle', muted: true, volume: 0.4 });
  expect(await offscreenCount(page)).toBe(0);
  expect(await page.evaluate(() => chrome.storage.local.get(['muted', 'volume']))).toEqual({ muted: true, volume: 0.4 });
  await page.close();
  page = await openPopup(context, extensionId);
  await expect(page.locator('#btn-mute')).toHaveAccessibleName('Unmute');
  expect(await offscreenCount(page)).toBe(0);
  await send(page, { type: 'play', channel: CHANNEL });
  await expect.poll(async () => (await send(page, { type: 'getState' })).status).toBe('playing');
  expect(await send(page, { type: 'getState' })).toMatchObject({ muted: true, volume: 0.4 });
  expect(await evaluateOffscreen(page, '[audio.muted, audio.volume]')).toEqual([true, 0.4]);
  await send(page, { type: 'mute', muted: false });
  expect(await page.evaluate(() => chrome.storage.local.get('muted'))).toEqual({ muted: false });
});
