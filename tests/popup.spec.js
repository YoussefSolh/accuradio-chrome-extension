const { test, expect } = require('./fixtures');
const { rawChannel, rawSong, rawAd, send, openBrowse } = require('./helpers');

const LOGIN_URL = 'https://www.accuradio.com/log-in';

const openPopup = async (context, extensionId) => {
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await openBrowse(popup);
  return popup;
};

const loggedIn = (api) => {
  api.loggedIn = true;
  api.favorites = [rawChannel('Twang', 1), rawChannel('Bluegrass', 2)];
};

test('popup page loads with title "AccuRadio Login"', async ({ context, extensionId }) => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(page).toHaveTitle('AccuRadio Login');
});

test('logged out: shows #state-logged-out, no favorites, no error', async ({ api, context, extensionId }) => {
  const popup = await openPopup(context, extensionId);
  await popup.locator('#tab-favorites').click();
  await expect(popup.locator('#state-logged-out')).toBeVisible();
  await expect(popup.locator('#open-login')).toBeVisible();
  await expect(popup.locator('#favorites')).toBeHidden();
  await expect(popup.locator('#np-title')).toHaveText('Nothing playing');
  await expect(popup.locator('#btn-playpause')).toBeDisabled();
  await expect(popup.locator('#error-message')).toBeHidden();
  expect(api.unexpected).toEqual([]);
});

test('expired session: AccuRadio still returns its default channel, but popup shows logged-out, not a list', async ({ api, context, extensionId }) => {
  api.loggedIn = false;
  api.favorites = [rawChannel('Five-Star Radio', 9)];
  const popup = await openPopup(context, extensionId);
  await popup.locator('#tab-favorites').click();
  await expect(popup.locator('#state-logged-out')).toBeVisible();
  await expect(popup.locator('button.channel')).toHaveCount(0);
});

test('clicking #open-login opens a tab on www.accuradio.com', async ({ context, extensionId }) => {
  const popup = await openPopup(context, extensionId);
  await popup.locator('#tab-favorites').click();
  const [newPage] = await Promise.all([
    context.waitForEvent('page'),
    popup.locator('#open-login').click(),
  ]);
  await expect(newPage).toHaveURL(LOGIN_URL);
  expect(newPage.url()).toBe(LOGIN_URL);
  await expect(popup.locator('#error-message')).toBeHidden();
});

test('clicking #open-login twice does not open a duplicate tab', async ({ context, extensionId }) => {
  const popup = await openPopup(context, extensionId);
  await popup.locator('#tab-favorites').click();
  let created = 0;
  context.on('page', () => created++);
  const first = context.waitForEvent('page');
  await popup.locator('#open-login').click();
  const loginTab = await first;
  await expect(loginTab).toHaveURL(LOGIN_URL);
  await popup.locator('#open-login').click();
  // Let the second click's handler settle: a round-trip to the popup's JS and the extension worker.
  await popup.evaluate(() => new Promise((r) => requestAnimationFrame(() => r())));
  await popup.evaluate(() => chrome.tabs.query({}));
  await expect.poll(() => created, { intervals: [100], timeout: 1000 }).toBe(1);
  expect(context.pages().filter((p) => p.url().startsWith(LOGIN_URL)).length).toBe(1);
});

test('logged in: favorites render as channel buttons', async ({ api, context, extensionId }) => {
  loggedIn(api);
  const popup = await openPopup(context, extensionId);
  await popup.locator('#tab-favorites').click();
  await expect(popup.locator('#favorites button.channel')).toHaveText(['Twang', 'Bluegrass']);
  await expect(popup.locator('#state-logged-out')).toBeHidden();
  await expect(popup.locator('#np-title')).toHaveText('Nothing playing');
  await expect(popup.locator('#btn-playpause')).toBeDisabled();
  await expect(popup.locator('#error-message')).toBeHidden();
});

test('channel without art shows a colored initial tile, not a broken image', async ({ api, context, extensionId }) => {
  api.loggedIn = true;
  const noArt = { ...rawChannel('Zydeco', 3) };
  delete noArt.oldid;
  api.favorites = [noArt, rawChannel('Twang', 1)];
  const popup = await openPopup(context, extensionId);
  await popup.locator('#tab-favorites').click();
  const noArtButton = popup.locator('button.channel', { hasText: 'Zydeco' });
  await expect(noArtButton).toBeVisible();
  await expect(noArtButton.locator('.tile')).toHaveAttribute('data-initial', 'Z');
  await expect(noArtButton.locator('img')).toHaveCount(0);
  expect(api.unexpected).toEqual([]);
});

test('channel art that fails to load falls back to the initial tile', async ({ api, context, extensionId }) => {
  loggedIn(api);
  const popup = await openPopup(context, extensionId);
  await popup.locator('#tab-favorites').click();
  const button = popup.locator('button.channel', { hasText: 'Twang' });
  await expect(button.locator('img')).toHaveCount(1);
  await button.locator('img').evaluate((img) => img.dispatchEvent(new Event('error')));
  await expect(button.locator('img')).toHaveCount(0);
  await expect(button.locator('.tile')).toHaveAttribute('data-initial', 'T');
});

test('clicking a channel plays it: now-playing and controls', async ({ api, context, extensionId }) => {
  loggedIn(api);
  api.playlist = [rawAd(), rawSong('a'), rawAd(), rawSong('b')];
  const popup = await openPopup(context, extensionId);
  await popup.locator('#tab-favorites').click();
  await popup.locator('button.channel', { hasText: 'Twang' }).click();

  await expect(popup.locator('#np-title')).toHaveText('Song a');
  await expect(popup.locator('#np-artist')).toHaveText('Artist a');
  await expect(popup.locator('#np-channel')).toHaveText('Twang');
  await expect(popup.locator('#np-art')).toHaveAttribute('src', 'https://cdn.accuradio.com/static/images/covers300/covers/a-f/a.jpg');
  await expect(popup.locator('#btn-playpause')).toHaveAttribute('aria-label', 'Pause');

  await popup.locator('#btn-playpause').click();
  await expect(popup.locator('#btn-playpause')).toHaveAttribute('aria-label', 'Play');
  await popup.locator('#btn-playpause').click();
  await expect(popup.locator('#btn-playpause')).toHaveAttribute('aria-label', 'Pause');

  await popup.locator('#btn-next').click();
  await expect(popup.locator('#np-title')).toHaveText('Song b');
  expect(api.unexpected).toEqual([]);
});

test('closing and reopening the popup shows the current now-playing state', async ({ api, context, extensionId }) => {
  loggedIn(api);
  api.playlist = [rawSong('a'), rawSong('b')];
  const first = await openPopup(context, extensionId);
  await first.locator('#tab-favorites').click();
  await first.locator('button.channel', { hasText: 'Bluegrass' }).click();
  await expect(first.locator('#np-title')).toHaveText('Song a');
  await first.locator('#btn-playpause').click();
  await expect(first.locator('#btn-playpause')).toHaveAttribute('aria-label', 'Play');
  await first.close();

  const second = await openPopup(context, extensionId);
  await expect(second.locator('#now-playing')).toBeVisible();
  await expect(second.locator('#np-title')).toHaveText('Song a');
  await expect(second.locator('#np-channel')).toHaveText('Bluegrass');
  await expect(second.locator('#btn-playpause')).toHaveAttribute('aria-label', 'Play');
});

test('now-playing still shows when reopened offline', async ({ api, context, extensionId }) => {
  loggedIn(api);
  api.playlist = [rawSong('a')];
  const first = await openPopup(context, extensionId);
  await first.locator('#tab-favorites').click();
  await first.locator('button.channel', { hasText: 'Twang' }).click();
  await expect(first.locator('#np-title')).toHaveText('Song a');
  await first.close();
  await context.setOffline(true);
  const second = await openPopup(context, extensionId);
  await expect(second.locator('#np-title')).toHaveText('Song a');
  // the saved favorites of the last verified account stand in for the unreachable site, flagged by the note
  await expect(second.locator('#cache-note')).toBeVisible();
  await expect(second.locator('#favorites button.channel', { hasText: 'Twang' })).toBeVisible();
});

test('ad placeholder items are never shown in the popup', async ({ api, context, extensionId }) => {
  loggedIn(api);
  api.playlist = [rawAd(), rawAd(), rawSong('a'), rawAd(), rawSong('b')];
  const popup = await openPopup(context, extensionId);
  await popup.locator('#tab-favorites').click();
  await popup.locator('button.channel', { hasText: 'Twang' }).click();
  await expect(popup.locator('#np-title')).toHaveText('Song a');
  await popup.locator('#btn-next').click();
  await expect(popup.locator('#np-title')).toHaveText('Song b');
  const text = await popup.locator('body').innerText();
  expect(text).not.toMatch(/sweeper|runspot/i);
  expect(api.audioRequests.every((u) => u.includes('/stub/'))).toBe(true);
});

test('daily limit shows a readable #error-message and a later channel still plays', async ({ api, context, extensionId }) => {
  loggedIn(api);
  api.playlist = { status: 'error', reason: 'exceeded_daily_limits' };
  const popup = await openPopup(context, extensionId);
  await popup.locator('#tab-favorites').click();
  await popup.locator('button.channel', { hasText: 'Twang' }).click();
  await expect(popup.locator('#error-message')).toBeVisible();
  await expect(popup.locator('#error-message')).toContainText(/daily/i);
  await expect(popup.locator('#np-title')).toHaveText('Nothing playing');
  await expect(popup.locator('#btn-playpause')).toBeDisabled();

  api.playlist = [rawSong('a')];
  await popup.locator('button.channel', { hasText: 'Bluegrass' }).click();
  await expect(popup.locator('#np-title')).toHaveText('Song a');
  await expect(popup.locator('#error-message')).toBeHidden();
});

test('a failing playlist (HTTP/other error) shows #error-message', async ({ api, context, extensionId }) => {
  loggedIn(api);
  api.playlist = { status: 'error', reason: 'not_enough_songs' };
  const popup = await openPopup(context, extensionId);
  await popup.locator('#tab-favorites').click();
  await popup.locator('button.channel', { hasText: 'Twang' }).click();
  await expect(popup.locator('#error-message')).toBeVisible();
  await expect(popup.locator('#error-message')).toContainText(/\S/);
});

test('offline popup shows #error-message', async ({ context, extensionId }) => {
  await context.setOffline(true);
  const popup = await openPopup(context, extensionId);
  await popup.locator('#tab-favorites').click();
  await expect(popup.locator('#error-message')).toBeVisible();
  await expect(popup.locator('#error-message')).toContainText(/offline|connect/i);
});

test('a Favorites request error is only visible while browsing Favorites', async ({ api, context, extensionId }) => {
  loggedIn(api);
  api.favoritesStatus = 500;
  const popup = await openPopup(context, extensionId);
  const error = popup.locator('#error-message');
  await expect(popup.locator('#history-empty')).toBeVisible();
  await expect(error).toBeHidden();
  await popup.locator('#tab-favorites').click();
  await expect(error).toBeVisible();
  await expect(error).toContainText(/try again/i);
  await popup.locator('#tab-played').click();
  await expect(error).toBeHidden();
  await popup.locator('#tab-favorites').click();
  await expect(error).toBeVisible();
  await popup.locator('#btn-browse').click();
  await expect(error).toBeHidden();
});

// Simulates the service worker still waking: the first `failures` sendMessage calls reject like Chrome does.
const failFirstSends = (popup, failures) => popup.addInitScript((n) => {
  const real = chrome.runtime.sendMessage.bind(chrome.runtime);
  window.__sendCalls = 0;
  chrome.runtime.sendMessage = (...args) => {
    if (++window.__sendCalls <= n) return Promise.reject(new Error('Could not establish connection. Receiving end does not exist.'));
    return real(...args);
  };
}, failures);

test('popup retries sendMessage when the service worker is still waking', async ({ api, context, extensionId }) => {
  loggedIn(api);
  api.playlist = [rawSong('a')];
  const popup = await context.newPage();
  await failFirstSends(popup, 2);
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await openBrowse(popup);
  await popup.locator('#tab-favorites').click();
  await popup.locator('button.channel', { hasText: 'Twang' }).click();
  await expect(popup.locator('#np-title')).toHaveText('Song a');
  await expect(popup.locator('#error-message')).toBeHidden();
  expect(await popup.evaluate(() => window.__sendCalls)).toBeGreaterThanOrEqual(3);
});

test('popup shows the unavailable error after 2 retries all fail', async ({ api, context, extensionId }) => {
  loggedIn(api);
  const popup = await context.newPage();
  await failFirstSends(popup, 3);
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(popup.locator('#error-message')).toBeVisible();
  await expect(popup.locator('#error-message')).toContainText(/did not respond/i);
  expect(await popup.evaluate(() => window.__sendCalls)).toBe(3);
});

test('volume: slider and mute button drive the player and reflect its state', async ({ api, context, extensionId }) => {
  loggedIn(api);
  api.playlist = [rawSong('a')];
  const popup = await openPopup(context, extensionId);
  await popup.locator('#tab-favorites').click();
  await popup.locator('button.channel', { hasText: 'Twang' }).click();
  await expect(popup.locator('#np-title')).toHaveText('Song a');
  await expect(popup.locator('#volume')).toHaveValue('70');
  await expect(popup.locator('#volume')).toHaveAttribute('aria-label', 'Volume');
  await expect(popup.locator('#btn-mute')).toHaveAttribute('aria-label', 'Mute');

  await popup.locator('#volume').fill('40');
  await expect.poll(async () => (await send(popup, { type: 'getState' })).volume).toBe(0.4);

  await popup.locator('#btn-mute').click();
  await expect(popup.locator('#btn-mute')).toHaveAttribute('aria-label', 'Unmute');
  expect(await send(popup, { type: 'getState' })).toMatchObject({ muted: true, volume: 0.4 });
  await popup.locator('#btn-mute').click();
  await expect(popup.locator('#btn-mute')).toHaveAttribute('aria-label', 'Mute');

  // changes made elsewhere are reflected by the controls
  await send(popup, { type: 'volume', value: 0.75 });
  await expect(popup.locator('#volume')).toHaveValue('75');
  await send(popup, { type: 'mute', muted: true });
  await expect(popup.locator('#btn-mute')).toHaveAttribute('aria-label', 'Unmute');
});

test('volume level persists across popup close and reopen', async ({ api, context, extensionId }) => {
  loggedIn(api);
  api.playlist = [rawSong('a')];
  const first = await openPopup(context, extensionId);
  await first.locator('#tab-favorites').click();
  await first.locator('button.channel', { hasText: 'Twang' }).click();
  await expect(first.locator('#np-title')).toHaveText('Song a');
  await first.locator('#volume').fill('30');
  await expect.poll(async () => (await send(first, { type: 'getState' })).volume).toBe(0.3);
  await first.close();
  const second = await openPopup(context, extensionId);
  await expect(second.locator('#now-playing')).toBeVisible();
  await expect(second.locator('#volume')).toHaveValue('30');
});

// ---- Played songs tab ----
const entry = (n, minutesAgo, extra = {}) => ({
  channelId: `chan-${n}`, andoid: 700 + n, channelTitle: n === 1 ? 'Twang' : 'Bluegrass', channelArt: null,
  title: `Old song ${n}`, artist: `Old artist ${n}`, artUrl: null, playedAt: Date.now() - minutesAgo * 60000, ...extra,
});
const seedPlayed = (popup, entries) => popup.evaluate((h) => chrome.storage.local.set({ playedSongs: h }), entries);

test('tabs: History selected by default, arrow keys/Home/End move selection and panels', async ({ api, context, extensionId }) => {
  loggedIn(api);
  const popup = await openPopup(context, extensionId);
  await expect(popup.locator('[role=tablist]')).toBeVisible();
  const fav = popup.locator('#tab-favorites');
  const site = popup.locator('#tab-history');
  const hist = popup.locator('#tab-played');
  await expect(fav).toHaveAttribute('role', 'tab');
  await expect(site).toHaveAttribute('aria-selected', 'true');
  await expect(fav).toHaveAttribute('aria-selected', 'false');
  await expect(hist).toHaveAttribute('aria-selected', 'false');
  await expect(popup.locator('#history-panel')).toBeVisible();
  await expect(popup.locator('#played-panel')).toBeHidden();
  await expect(popup.locator('#played-panel')).toHaveAttribute('role', 'tabpanel');

  await site.focus();
  await popup.keyboard.press('ArrowRight');
  await expect(fav).toHaveAttribute('aria-selected', 'true');
  await expect(fav).toBeFocused();
  await expect(popup.locator('#favorites-section')).toBeVisible();
  await popup.keyboard.press('ArrowRight');
  await expect(hist).toHaveAttribute('aria-selected', 'true');
  await expect(hist).toBeFocused();
  await expect(popup.locator('#played-panel')).toBeVisible();
  await expect(popup.locator('#favorites-section')).toBeHidden();
  await popup.keyboard.press('ArrowRight'); // wraps
  await expect(site).toHaveAttribute('aria-selected', 'true');
  await popup.keyboard.press('End');
  await expect(hist).toHaveAttribute('aria-selected', 'true');
  await popup.keyboard.press('Home');
  await expect(site).toHaveAttribute('aria-selected', 'true');
  await popup.keyboard.press('ArrowLeft');
  await expect(hist).toHaveAttribute('aria-selected', 'true');
});

test('the selected tab persists across popup opens', async ({ api, context, extensionId }) => {
  loggedIn(api);
  const first = await openPopup(context, extensionId);
  await first.locator('#tab-played').click();
  await expect(first.locator('#tab-played')).toHaveAttribute('aria-selected', 'true');
  await first.close();
  const second = await openPopup(context, extensionId);
  await expect(second.locator('#tab-played')).toHaveAttribute('aria-selected', 'true');
  await expect(second.locator('#played-panel')).toBeVisible();
  await second.locator('#tab-favorites').click();
  await second.close();
  const third = await openPopup(context, extensionId);
  await expect(third.locator('#tab-favorites')).toHaveAttribute('aria-selected', 'true');
});

test('played songs: empty state, no clear button', async ({ api, context, extensionId }) => {
  loggedIn(api);
  const popup = await openPopup(context, extensionId);
  await popup.locator('#tab-played').click();
  await expect(popup.locator('#played-empty')).toHaveText('Nothing played yet');
  await expect(popup.locator('#clear-played')).toBeHidden();
  await expect(popup.locator('#played .played-item')).toHaveCount(0);
});

test('played songs: rows show title, artist, channel and relative time, newest first; visible when logged out', async ({ api, context, extensionId }) => {
  api.loggedIn = false;
  const popup = await openPopup(context, extensionId);
  await popup.locator('#tab-favorites').click();
  await expect(popup.locator('#state-logged-out')).toBeVisible();
  const entries = [entry(1, 5), entry(2, 120)];
  await seedPlayed(popup, entries);
  await popup.locator('#tab-played').click();
  const rows = popup.locator('#played .played-item');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('Old song 1');
  await expect(rows.nth(0)).toContainText('Old artist 1');
  await expect(rows.nth(0)).toContainText('Twang');
  await expect(rows.nth(0)).toContainText('5 min ago');
  await expect(rows.nth(1)).toContainText('Old song 2');
  await expect(rows.nth(1)).toContainText('2 h ago');
  const titles = await popup.evaluate((timestamps) => timestamps.map((ts) =>
    new Date(ts).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })),
  entries.map((entry) => entry.playedAt));
  await expect(rows.nth(0)).toHaveAttribute('title', titles[0]);
  await expect(rows.nth(1)).toHaveAttribute('title', titles[1]);
  await expect(popup.locator('#played-empty')).toBeHidden();
  await expect(popup.locator('#clear-played')).toBeVisible();
});

test('played songs: channel rows are passive list items and do not start playback', async ({ api, context, extensionId }) => {
  loggedIn(api);
  api.playlist = [rawSong('a')];
  const popup = await openPopup(context, extensionId);
  await seedPlayed(popup, [entry(1, 1), entry(2, 9)]);
  await popup.locator('#tab-played').click();
  const list = popup.locator('#played');
  const row = list.locator('.played-item', { hasText: 'Old song 2' });
  const before = await send(popup, { type: 'getState' });
  await row.click();
  expect(await send(popup, { type: 'getState' })).toEqual(before);
  await expect(popup.locator('#np-title')).toHaveText('Nothing playing');
  expect(api.playlistRequests).toEqual([]);
  await expect(list).toHaveRole('list');
  await expect(row).toHaveRole('listitem');
  await expect(list.getByRole('button').or(list.getByRole('link'))).toHaveCount(0);
  expect(await row.evaluate((element) => element.tabIndex)).toBe(-1);
  await expect(row).toHaveCSS('cursor', 'auto');
});

test('played songs: Clear is the first control above the list and stays visible while scrolling', async ({ context, extensionId }) => {
  const popup = await openPopup(context, extensionId);
  await seedPlayed(popup, Array.from({ length: 50 }, (_, i) => entry(i, i)));
  await popup.locator('#tab-played').click();
  const panel = popup.locator('#played-panel');
  const clear = panel.locator('#clear-played');
  const list = panel.locator('#played');
  await expect(panel.getByRole('button').first()).toHaveAttribute('id', 'clear-played');
  expect((await clear.boundingBox()).y).toBeLessThan((await list.boundingBox()).y);
  await panel.locator('.played-item').last().scrollIntoViewIfNeeded();
  await expect(clear).toBeInViewport();
});

test('played songs: a newly played track appears live, and Clear played songs empties the list', async ({ api, context, extensionId }) => {
  loggedIn(api);
  api.playlist = [rawSong('a')];
  const popup = await openPopup(context, extensionId);
  await popup.locator('#tab-played').click();
  await expect(popup.locator('#played-empty')).toBeVisible();
  await popup.locator('#tab-favorites').click();
  await popup.locator('button.channel', { hasText: 'Twang' }).click();
  await expect(popup.locator('#np-title')).toHaveText('Song a');
  await popup.locator('#tab-played').click();
  await expect(popup.locator('#played .played-item')).toHaveCount(1);
  await expect(popup.locator('#played .played-item')).toContainText('Song a');
  await expect(popup.locator('#played .played-item')).toContainText('just now');
  await popup.locator('#clear-played').click();
  await expect(popup.locator('#played .played-item')).toHaveCount(0);
  await expect(popup.locator('#played-empty')).toHaveText('Nothing played yet');
  await expect(popup.locator('#clear-played')).toBeHidden();
  expect(await popup.evaluate(async () => (await chrome.storage.local.get('playedSongs')).playedSongs)).toEqual([]);
});

test('now-playing: current channel is highlighted, equalizer class only while playing, spinner hidden once a track plays', async ({ api, context, extensionId }) => {
  loggedIn(api);
  api.playlist = [rawSong('a')];
  const popup = await openPopup(context, extensionId);
  await popup.locator('#tab-favorites').click();
  await popup.locator('button.channel', { hasText: 'Twang' }).click();
  await expect(popup.locator('#np-title')).toHaveText('Song a');
  await expect(popup.locator('#np-spinner')).toBeHidden();
  const twang = popup.locator('button.channel', { hasText: 'Twang' });
  await expect(twang).toHaveClass(/current/);
  await expect(twang).toHaveClass(/playing/);
  await expect(popup.locator('button.channel', { hasText: 'Bluegrass' })).not.toHaveClass(/current/);
  await popup.locator('#btn-playpause').click();
  await expect(twang).not.toHaveClass(/playing/);
  await expect(twang).toHaveClass(/current/);
});

test('a failed Play shows the error in #error-message instead of silently dropping the loading UI', async ({ api, context, extensionId }) => {
  loggedIn(api);
  const popup = await openPopup(context, extensionId);
  await popup.locator('#tab-favorites').click();
  await expect(popup.locator('button.channel')).toHaveCount(2);
  const [worker] = context.serviceWorkers();
  await worker.evaluate(() => { chrome.offscreen.createDocument = () => Promise.reject(new Error('boom')); });
  await popup.locator('button.channel', { hasText: 'Twang' }).click();
  await expect(popup.locator('#error-message')).toBeVisible();
  await expect(popup.locator('#error-message')).toContainText(/could not start/i);
  await expect(popup.locator('#np-title')).toHaveText('Nothing playing');
  await expect(popup.locator('#btn-playpause')).toBeDisabled();
});

test('art loads without CDN host permissions (element-based image loading)', async ({ api, context, extensionId }) => {
  loggedIn(api);
  api.playlist = [rawSong('a')];
  const popup = await openPopup(context, extensionId);
  await popup.locator('#tab-favorites').click();
  const tileImg = popup.locator('button.channel', { hasText: 'Twang' }).locator('img');
  await expect.poll(() => tileImg.evaluate((img) => img.complete && img.naturalWidth > 0)).toBe(true);
  await popup.locator('button.channel', { hasText: 'Twang' }).click();
  await expect(popup.locator('#np-title')).toHaveText('Song a');
  await expect.poll(() => popup.locator('#np-art').evaluate((img) => img.complete && img.naturalWidth > 0)).toBe(true);
});

test('manifest requests host access to www.accuradio.com only', async () => {
  const manifest = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, '..', 'extension', 'manifest.json'), 'utf8'));
  expect(manifest.host_permissions).toEqual(['https://www.accuradio.com/*']);
});

test('the local tab is labelled "Played songs" and does not reuse the old ids', async ({ api, context, extensionId }) => {
  loggedIn(api);
  const popup = await openPopup(context, extensionId);
  await expect(popup.locator('#tab-played')).toHaveText('Played songs');
  await popup.locator('#tab-played').click();
  await expect(popup.locator('#clear-played')).toBeHidden();
  await expect(popup.locator('#history, #clear-history')).toHaveCount(0);
});

test('an unknown stored activeTab falls back to History', async ({ api, context, extensionId }) => {
  loggedIn(api);
  const first = await openPopup(context, extensionId);
  await first.evaluate(() => chrome.storage.local.set({ activeTab: 'bogus' }));
  await first.close();
  const second = await openPopup(context, extensionId);
  await expect(second.locator('#tab-history')).toHaveAttribute('aria-selected', 'true');
  await expect(second.locator('#history-panel')).toBeVisible();
});

test('Clear played songs button text', async ({ api, context, extensionId }) => {
  loggedIn(api);
  const popup = await openPopup(context, extensionId);
  await seedPlayed(popup, [entry(1, 5)]);
  await popup.locator('#tab-played').click();
  await expect(popup.locator('#clear-played')).toHaveText('Clear played songs');
});

test('volume slider: range 0-100, starts at 70 by default, shows a stored 1.0 as 100', async ({ api, context, extensionId }) => {
  loggedIn(api);
  api.playlist = [rawSong('a')];
  const first = await openPopup(context, extensionId);
  await first.locator('#tab-favorites').click();
  await expect(first.locator('#volume')).toHaveAttribute('min', '0');
  await expect(first.locator('#volume')).toHaveAttribute('max', '100');
  await expect(first.locator('#volume')).toHaveValue('70');
  await first.evaluate(() => chrome.storage.local.set({ volume: 1 }));
  await first.locator('button.channel', { hasText: 'Twang' }).click();
  await expect(first.locator('#np-title')).toHaveText('Song a');
  await expect(first.locator('#volume')).toHaveValue('100');
  await first.close();
  const second = await openPopup(context, extensionId);
  await expect(second.locator('#volume')).toHaveValue('100');
});

test('layout: side gaps match with a scrolling list, and a long song title does not resize the player', async ({ api, context, extensionId }) => {
  api.loggedIn = true;
  api.favorites = Array.from({ length: 30 }, (_, i) => rawChannel(`Channel ${i}`, i + 1));
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await openBrowse(popup);
  await popup.getByRole('tab', { name: 'Favorites' }).click();
  await expect(popup.locator('#favorites button')).toHaveCount(30);
  const box = (selector) => popup.locator(selector).boundingBox();
  const [body, tabs, list] = [await box('body'), await box('.tabs'), await box('#favorites')];
  for (const el of [tabs, list]) {
    expect(el.x - body.x).toBeCloseTo(12, 0);
    expect(body.x + body.width - (el.x + el.width)).toBeCloseTo(12, 0);
  }
  const before = (await box('#now-playing')).height;
  await popup.evaluate(() => {
    document.getElementById('np-title').textContent = 'A very long song title '.repeat(8);
    document.getElementById('np-artist').textContent = 'Artist';
    document.getElementById('np-channel').textContent = 'Channel';
  });
  expect((await box('#now-playing')).height).toBe(before);
  expect(api.unexpected).toEqual([]);
});
