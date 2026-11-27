const { test, expect } = require('./fixtures');
const { rawChannel, rawSong, rawHistoryTrack, send } = require('./helpers');

const openPopup = async (context, extensionId) => {
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  return popup;
};
const loggedIn = (api) => {
  api.loggedIn = true;
  api.favorites = [rawChannel('Twang', 1)];
};
const openHistory = async (api, context, extensionId) => {
  const popup = await openPopup(context, extensionId);
  await popup.locator('#tab-history').click();
  return popup;
};
const played = (page) => page.evaluate(async () => (await chrome.storage.local.get('playedSongs')).playedSongs || []);

test('three tabs in order: Favorites, History, Played songs', async ({ api, context, extensionId }) => {
  loggedIn(api);
  const popup = await openPopup(context, extensionId);
  await expect(popup.locator('[role=tablist] [role=tab]')).toHaveText(['Favorites', 'History', 'Played songs']);
  await expect(popup.locator('#tab-history')).toHaveAttribute('aria-selected', 'false');
});

test('History renders the site tracks as rows (title, artist, year, replay affordance), newest first', async ({ api, context, extensionId }) => {
  loggedIn(api);
  api.siteHistory = [rawHistoryTrack('one'), rawHistoryTrack('two', { album: { year: 1985, cdcover: '/covers/x/two.jpg' } })];
  const popup = await openHistory(api, context, extensionId);
  const rows = popup.locator('#history-list .history-item');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('Hist one');
  await expect(rows.nth(0)).toContainText('Hartist one');
  await expect(rows.nth(0)).toContainText('1977');
  await expect(rows.nth(0)).toContainText('Replay');
  await expect(rows.nth(1)).toContainText('Hist two');
  await expect(rows.nth(1)).toContainText('1985');
  await expect(rows.nth(0).locator('.tile')).toHaveAttribute('data-initial', 'H');
  for (const id of ['history-empty', 'history-error', 'history-logged-out']) await expect(popup.locator(`#${id}`)).toBeHidden();
  expect(api.unexpected).toEqual([]);
});

test('History requests ?l=32 and shows up to 32 rows', async ({ api, context, extensionId }) => {
  loggedIn(api);
  api.siteHistory = Array.from({ length: 40 }, (_, i) => rawHistoryTrack(`n${i}`));
  const popup = await openHistory(api, context, extensionId);
  await expect(popup.locator('#history-list .history-item')).toHaveCount(32);
  const requests = api.wwwRequests.filter((r) => r.url.startsWith('/listener/track-history/'));
  expect(requests.map((r) => r.url)).toEqual(['/listener/track-history/?l=32']);
});

test('History: empty state', async ({ api, context, extensionId }) => {
  loggedIn(api);
  api.siteHistory = [];
  const popup = await openHistory(api, context, extensionId);
  await expect(popup.locator('#history-empty')).toHaveText('No songs in your AccuRadio history yet');
  await expect(popup.locator('#history-list .history-item')).toHaveCount(0);
  await expect(popup.locator('#history-error')).toBeHidden();
});

test('History: a failing request shows a readable #history-error', async ({ api, context, extensionId }) => {
  loggedIn(api);
  api.siteHistoryStatus = 500;
  const popup = await openHistory(api, context, extensionId);
  await expect(popup.locator('#history-error')).toBeVisible();
  await expect(popup.locator('#history-error')).toContainText(/try again/i);
  await expect(popup.locator('#history-empty')).toBeHidden();
  await expect(popup.locator('#history-list .history-item')).toHaveCount(0);
});

test('History: a non-array response is an error, not an empty list', async ({ api, context, extensionId }) => {
  loggedIn(api);
  api.siteHistory = { status: 'error' };
  const popup = await openHistory(api, context, extensionId);
  await expect(popup.locator('#history-error')).toBeVisible();
});

test('History: logged out shows the log-in hint and never requests the history', async ({ api, context, extensionId }) => {
  api.loggedIn = false;
  api.siteHistory = [rawHistoryTrack('one')];
  const popup = await openHistory(api, context, extensionId);
  await expect(popup.locator('#history-logged-out')).toHaveText('Log in on accuradio.com to see your history');
  await expect(popup.locator('#history-list .history-item')).toHaveCount(0);
  for (const id of ['history-empty', 'history-error']) await expect(popup.locator(`#${id}`)).toBeHidden();
  expect(api.wwwRequests.some((r) => r.url.startsWith('/listener/track-history/'))).toBe(false);
});

test('clicking a History row plays that track directly (no channel, no playlist request)', async ({ api, context, extensionId }) => {
  loggedIn(api);
  api.siteHistory = [rawHistoryTrack('one'), rawHistoryTrack('two')];
  const popup = await openHistory(api, context, extensionId);
  await popup.locator('#history-list .history-item', { hasText: 'Hist two' }).click();
  await expect(popup.locator('#now-playing')).toBeVisible();
  await expect(popup.locator('#np-title')).toHaveText('Hist two');
  await expect(popup.locator('#np-artist')).toHaveText('Hartist two');
  await expect(popup.locator('#np-channel')).toHaveText('From your history');
  await expect(popup.locator('#btn-playpause')).toHaveAttribute('aria-label', 'Pause');
  expect(api.playlistRequests).toEqual([]);
  expect(api.audioRequests.some((u) => u.includes('/stub/h-two.m4a'))).toBe(true);
  await popup.locator('#btn-playpause').click();
  await expect(popup.locator('#btn-playpause')).toHaveAttribute('aria-label', 'Play');
  await popup.locator('#btn-playpause').click();
  await expect(popup.locator('#btn-playpause')).toHaveAttribute('aria-label', 'Pause');
});

test('a replayed history track goes back to idle when it ends, without fetching a playlist', async ({ api, context, extensionId }) => {
  loggedIn(api);
  api.audioSeconds = 1;
  api.siteHistory = [rawHistoryTrack('one')];
  const popup = await openHistory(api, context, extensionId);
  await popup.locator('#history-list .history-item').click();
  await expect(popup.locator('#np-title')).toHaveText('Hist one');
  await expect.poll(async () => (await send(popup, { type: 'getState' })).status, { timeout: 15000 }).toBe('idle');
  await expect(popup.locator('#now-playing')).toBeHidden();
  await popup.waitForTimeout(500);
  expect(api.playlistRequests).toEqual([]);
});

test('a replayed history track is recorded in Played songs and replays from there', async ({ api, context, extensionId }) => {
  loggedIn(api);
  api.siteHistory = [rawHistoryTrack('one')];
  const popup = await openHistory(api, context, extensionId);
  await popup.locator('#history-list .history-item').click();
  await expect(popup.locator('#np-title')).toHaveText('Hist one');
  await expect.poll(async () => (await played(popup)).length).toBe(1);
  expect((await played(popup))[0]).toMatchObject({ title: 'Hist one', artist: 'Hartist one', channelTitle: 'From your history' });
  await popup.locator('#btn-playpause').click();
  await popup.locator('#tab-played').click();
  await popup.locator('#played .played-item', { hasText: 'Hist one' }).click();
  await expect(popup.locator('#np-title')).toHaveText('Hist one');
  await expect(popup.locator('#np-channel')).toHaveText('From your history');
  expect(api.playlistRequests).toEqual([]);
});

test('History is fetched when selected (and on open when it was the active tab), never polled', async ({ api, context, extensionId }) => {
  loggedIn(api);
  api.siteHistory = [rawHistoryTrack('one')];
  const count = () => api.wwwRequests.filter((r) => r.url.startsWith('/listener/track-history/')).length;
  const first = await openPopup(context, extensionId);
  expect(count()).toBe(0);
  await first.locator('#tab-history').click();
  await expect(first.locator('#history-list .history-item')).toHaveCount(1);
  expect(count()).toBe(1);
  await first.close();
  const second = await openPopup(context, extensionId);
  await expect(second.locator('#tab-history')).toHaveAttribute('aria-selected', 'true');
  await expect(second.locator('#history-list .history-item')).toHaveCount(1);
  expect(count()).toBe(2);
  await second.waitForTimeout(800);
  expect(count()).toBe(2);
});

test('the extension only ever sends GETs to the site, and only GETs to the history endpoint', async ({ api, context, extensionId }) => {
  loggedIn(api);
  api.siteHistory = [rawHistoryTrack('one')];
  const popup = await openHistory(api, context, extensionId);
  await expect(popup.locator('#history-list .history-item')).toHaveCount(1);
  await popup.locator('#history-list .history-item').click();
  await expect(popup.locator('#np-title')).toHaveText('Hist one');
  await popup.locator('#tab-played').click();
  await popup.locator('#tab-history').click();
  await popup.locator('#tab-favorites').click();
  api.playlist = [rawSong('a')];
  await popup.locator('button.channel', { hasText: 'Twang' }).click();
  await expect(popup.locator('#np-title')).toHaveText('Song a');
  expect(api.wwwRequests.length).toBeGreaterThan(0);
  expect(api.wwwRequests.filter((r) => r.method !== 'GET')).toEqual([]);
  expect(api.wwwRequests.filter((r) => r.url.startsWith('/listener/track-history/')).every((r) => r.method === 'GET')).toBe(true);
});

test('History rows are rendered as text, never as HTML', async ({ api, context, extensionId }) => {
  loggedIn(api);
  api.siteHistory = [rawHistoryTrack('x', { title: '<img src=x onerror=alert(1)>', track_artist: '<b>bold</b>' })];
  const popup = await openHistory(api, context, extensionId);
  const row = popup.locator('#history-list .history-item');
  await expect(row).toContainText('<img src=x onerror=alert(1)>');
  await expect(row).toContainText('<b>bold</b>');
  await expect(row.locator('b, img[onerror]')).toHaveCount(0);
});

test('activeTab persistence covers the History tab', async ({ api, context, extensionId }) => {
  loggedIn(api);
  const first = await openPopup(context, extensionId);
  await first.locator('#tab-history').click();
  await first.close();
  const second = await openPopup(context, extensionId);
  await expect(second.locator('#tab-history')).toHaveAttribute('aria-selected', 'true');
  await expect(second.locator('#history-panel')).toBeVisible();
});

test('playTrack messages are validated: an untrusted audio host is rejected', async ({ api, context, extensionId }) => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  const bad = { title: 'x', artist: 'y', audioUrl: 'https://evil.example/x.m4a' };
  expect(await send(page, { type: 'playTrack', track: bad })).toMatchObject({ status: 'idle' });
  expect(api.unexpected).toEqual([]);
});
