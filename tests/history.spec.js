const { test, expect } = require('./fixtures');
const { rawChannel, rawSong, send, openBrowse } = require('./helpers');

const HISTORY_PATH = '/c/m/json/channel/?s=2014';

const openPopup = async (context, extensionId) => {
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await openBrowse(popup);
  return popup;
};
const loggedIn = (api) => {
  api.loggedIn = true;
  api.favorites = [rawChannel('Twang', 1)];
};
const openHistory = async (context, extensionId) => {
  const popup = await openPopup(context, extensionId);
  await popup.locator('#tab-history').click();
  return popup;
};
const played = (page) => page.evaluate(async () => (await chrome.storage.local.get('playedSongs')).playedSongs || []);
const historyRequests = (api) => api.wwwRequests.filter((r) => r.url.startsWith('/c/m/json/channel/'));
const TRACK = { title: 'Direct song', artist: 'Direct artist', album: '', year: 1977, duration: 200, audioUrl: 'https://d1qg6pckcqcdk0.cloudfront.net/stub/direct.m4a', secondaryUrl: null, artUrl: null };

test('History is first and selected when no activeTab is stored', async ({ api, context, extensionId }) => {
  loggedIn(api);
  const popup = await openPopup(context, extensionId);
  await expect(popup.locator('[role=tablist] [role=tab]')).toHaveText(['History', 'Favorites', 'Played songs']);
  expect(await popup.evaluate(() => chrome.storage.local.get('activeTab'))).toEqual({});
  await expect(popup.locator('#tab-history')).toHaveAttribute('aria-selected', 'true');
  await expect(popup.locator('#tab-favorites')).toHaveAttribute('aria-selected', 'false');
  await expect(popup.locator('#history-panel')).toBeVisible();
  await expect(popup.locator('#favorites-panel')).toBeHidden();
});

test('History renders the account channel history as channel cards, in the order returned', async ({ api, context, extensionId }) => {
  loggedIn(api);
  api.channelHistory = [rawChannel('Bluegrass', 2), rawChannel('Twang', 1), rawChannel('Jazz', 3)];
  const popup = await openHistory(context, extensionId);
  const cards = popup.locator('#history-list button.channel');
  await expect(cards).toHaveText(['Bluegrass', 'Twang', 'Jazz']);
  await expect(cards.nth(0)).toHaveAttribute('data-channel-id', 'chan-2');
  await expect(cards.nth(0).locator('.tile')).toHaveAttribute('data-initial', 'B');
  for (const id of ['history-empty', 'history-error', 'history-logged-out']) await expect(popup.locator(`#${id}`)).toBeHidden();
  expect(api.unexpected).toEqual([]);
});

test('the default History panel shows Loading while waiting for its first list', async ({ api, context, extensionId }) => {
  loggedIn(api);
  api.userStatusDelay = 2000;
  api.historyDelay = 2000;
  api.channelHistory = [rawChannel('Bluegrass', 2)];
  const popup = await openPopup(context, extensionId);
  await expect(popup.locator('#history-loading')).toBeVisible();
  await expect(popup.locator('#favorites-loading')).toBeHidden();
  await expect.poll(() => historyRequests(api).length).toBe(1);
  await expect(popup.locator('#history-loading')).toBeVisible();
  await expect(popup.locator('#history-list button.channel')).toHaveText('Bluegrass');
  await expect(popup.locator('#history-loading')).toBeHidden();
});

test('History shows every returned channel (not capped)', async ({ api, context, extensionId }) => {
  loggedIn(api);
  api.channelHistory = Array.from({ length: 38 }, (_, i) => rawChannel(`Chan ${i}`, 100 + i));
  const popup = await openHistory(context, extensionId);
  await expect(popup.locator('#history-list button.channel')).toHaveCount(38);
});

test('History: empty state', async ({ api, context, extensionId }) => {
  loggedIn(api);
  api.channelHistory = [];
  const popup = await openHistory(context, extensionId);
  await expect(popup.locator('#history-empty')).toHaveText('No channels in your history yet');
  await expect(popup.locator('#history-list button.channel')).toHaveCount(0);
  await expect(popup.locator('#history-error')).toBeHidden();
});

test('History: a failing request shows a readable #history-error', async ({ api, context, extensionId }) => {
  loggedIn(api);
  api.channelHistoryStatus = 500;
  const popup = await openHistory(context, extensionId);
  await expect(popup.locator('#history-error')).toBeVisible();
  await expect(popup.locator('#history-error')).toContainText(/try again/i);
  await expect(popup.locator('#history-empty')).toBeHidden();
  await expect(popup.locator('#history-list button.channel')).toHaveCount(0);
});

test('History: a response without a user_channels array is an error, not an empty list', async ({ api, context, extensionId }) => {
  loggedIn(api);
  api.channelHistory = { status: 'error' };
  const popup = await openHistory(context, extensionId);
  await expect(popup.locator('#history-error')).toBeVisible();
  await expect(popup.locator('#history-empty')).toBeHidden();
});

test('History: logged out shows the log-in hint and never requests the history', async ({ api, context, extensionId }) => {
  api.loggedIn = false;
  api.channelHistory = [rawChannel('Twang', 1)];
  const popup = await openHistory(context, extensionId);
  await expect(popup.locator('#state-logged-out')).toBeHidden();
  await expect(popup.locator('#favorites-loading')).toBeHidden();
  await expect(popup.locator('#history-logged-out')).toBeVisible();
  await expect(popup.locator('#history-logged-out')).toHaveText('Log in on accuradio.com to see your history');
  await expect(popup.locator('#history-list button.channel')).toHaveCount(0);
  for (const id of ['history-empty', 'history-error']) await expect(popup.locator(`#${id}`)).toBeHidden();
  expect(historyRequests(api)).toEqual([]);
});

test('clicking a History channel starts that channel and highlights it like a favorite', async ({ api, context, extensionId }) => {
  loggedIn(api);
  api.channelHistory = [rawChannel('Bluegrass', 2), rawChannel('Twang', 1)];
  api.playlist = [rawSong('a')];
  const popup = await openHistory(context, extensionId);
  await popup.locator('#history-list button.channel', { hasText: 'Bluegrass' }).click();
  await expect(popup.locator('#np-title')).toHaveText('Song a');
  await expect(popup.locator('#np-channel')).toHaveText('Bluegrass');
  expect(api.playlistRequests[0]).toContain('chan-2');
  expect(api.playlistRequests[0]).toContain('ando=702');
  const card = popup.locator('#history-list button.channel', { hasText: 'Bluegrass' });
  await expect(card).toHaveClass(/current/);
  await expect(card).toHaveClass(/playing/);
  await expect(popup.locator('#history-list button.channel', { hasText: 'Twang' })).not.toHaveClass(/current/);
});

test('History is fetched when shown and stale, never polled', async ({ api, context, extensionId }) => {
  loggedIn(api);
  api.channelHistory = [rawChannel('Bluegrass', 2)];
  const first = await context.newPage();
  await first.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(first.locator('#status')).toHaveText('Signed in');
  await expect(first.locator('#browse-panel')).toBeHidden();
  expect(historyRequests(api)).toEqual([]);
  await openBrowse(first);
  await expect(first.locator('#history-list button.channel')).toHaveCount(1);
  expect(historyRequests(api).map((r) => r.url)).toEqual([HISTORY_PATH]);
  await expect.poll(() => first.evaluate(async () => (await chrome.storage.local.get('cache:history'))['cache:history'])).toBeDefined();
  await first.evaluate(async () => {
    const key = 'cache:history';
    const { [key]: entry } = await chrome.storage.local.get(key);
    await chrome.storage.local.set({ [key]: { ...entry, fetchedAt: Date.now() - 180000 } });
  });
  await first.close();
  const second = await openPopup(context, extensionId);
  await expect(second.locator('#tab-history')).toHaveAttribute('aria-selected', 'true');
  await expect(second.locator('#history-list button.channel')).toHaveCount(1);
  await expect.poll(() => historyRequests(api).length).toBe(2);
  await second.waitForTimeout(800);
  expect(historyRequests(api)).toHaveLength(2);
  expect(historyRequests(api).every((r) => r.url === HISTORY_PATH && r.method === 'GET')).toBe(true);
});

test('the extension only ever sends GETs to the site', async ({ api, context, extensionId }) => {
  loggedIn(api);
  api.channelHistory = [rawChannel('Bluegrass', 2)];
  api.playlist = [rawSong('a')];
  const popup = await openHistory(context, extensionId);
  await expect(popup.locator('#history-list button.channel')).toHaveCount(1);
  await popup.locator('#history-list button.channel').click();
  await expect(popup.locator('#np-title')).toHaveText('Song a');
  await popup.locator('#tab-played').click();
  await popup.locator('#tab-history').click();
  await popup.locator('#tab-favorites').click();
  expect(api.wwwRequests.length).toBeGreaterThan(0);
  expect(api.wwwRequests.filter((r) => r.method !== 'GET')).toEqual([]);
});

test('History channel names are rendered as text, never as HTML', async ({ api, context, extensionId }) => {
  loggedIn(api);
  api.channelHistory = [rawChannel('<img src=x onerror=alert(1)>', 7)];
  const popup = await openHistory(context, extensionId);
  const card = popup.locator('#history-list button.channel');
  await expect(card).toContainText('<img src=x onerror=alert(1)>');
  await expect(card.locator('img[onerror]')).toHaveCount(0);
});

test('activeTab persistence covers the History tab', async ({ api, context, extensionId }) => {
  loggedIn(api);
  const first = await openPopup(context, extensionId);
  await first.locator('#tab-favorites').click();
  await first.locator('#tab-history').click();
  await expect.poll(() => first.evaluate(() => chrome.storage.local.get('activeTab'))).toEqual({ activeTab: 'history' });
  await first.close();
  const second = await openPopup(context, extensionId);
  await expect(second.locator('#tab-history')).toHaveAttribute('aria-selected', 'true');
  await expect(second.locator('#history-panel')).toBeVisible();
});

// ---- playTrack: direct single-track playback ----
test('a direct track plays with no channel, shows "From your history", and goes idle when it ends without a playlist fetch', async ({ api, context, extensionId }) => {
  loggedIn(api);
  api.audioSeconds = 1;
  const popup = await openPopup(context, extensionId);
  await send(popup, { type: 'playTrack', track: TRACK });
  await expect(popup.locator('#np-title')).toHaveText('Direct song');
  await expect(popup.locator('#np-channel')).toHaveText('From your history');
  expect(api.audioRequests.some((u) => u.includes('/stub/direct.m4a'))).toBe(true);
  await expect.poll(async () => (await send(popup, { type: 'getState' })).status, { timeout: 15000 }).toBe('idle');
  await expect(popup.locator('#np-title')).toHaveText('Nothing playing');
  await expect(popup.locator('#btn-playpause')).toBeDisabled();
  await popup.waitForTimeout(500);
  expect(api.playlistRequests).toEqual([]);
});

test('a direct track is recorded in Played songs and clicking its row leaves playback paused', async ({ api, context, extensionId }) => {
  loggedIn(api);
  api.audioSeconds = 30;
  const popup = await openPopup(context, extensionId);
  await send(popup, { type: 'playTrack', track: TRACK });
  await expect(popup.locator('#np-title')).toHaveText('Direct song');
  await expect.poll(async () => (await played(popup)).length).toBe(1);
  expect((await played(popup))[0]).toMatchObject({ title: 'Direct song', artist: 'Direct artist', channelTitle: 'From your history', audioUrl: TRACK.audioUrl });
  await popup.locator('#btn-playpause').click();
  await popup.locator('#tab-played').click();
  await expect(popup.locator('#btn-playpause')).toHaveAttribute('aria-label', 'Play');
  const before = await send(popup, { type: 'getState' });
  expect(before.status).toBe('paused');
  await popup.evaluate(() => {
    window.sentMessageTypes = [];
    const sendMessage = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage = (message, ...args) => {
      window.sentMessageTypes.push(message.type);
      return sendMessage(message, ...args);
    };
  });
  await popup.locator('#played .played-item', { hasText: 'Direct song' }).click();
  expect(await popup.evaluate(() => window.sentMessageTypes)).not.toContain('playTrack');
  expect(await send(popup, { type: 'getState' })).toEqual(before);
  await expect(popup.locator('#np-title')).toHaveText('Direct song');
  await expect(popup.locator('#np-channel')).toHaveText('From your history');
  expect(api.playlistRequests).toEqual([]);
});

test('playTrack messages are validated: an untrusted audio host is rejected', async ({ api, context, extensionId }) => {
  const page = await openPopup(context, extensionId);
  const bad = { title: 'x', artist: 'y', audioUrl: 'https://evil.example/x.m4a' };
  expect(await send(page, { type: 'playTrack', track: bad })).toMatchObject({ status: 'idle' });
  expect(api.unexpected).toEqual([]);
});
