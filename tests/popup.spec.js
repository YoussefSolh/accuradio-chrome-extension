const { test, expect } = require('./fixtures');
const { rawChannel, rawSong, rawAd } = require('./helpers');

const LOGIN_URL = 'https://www.accuradio.com/log-in';

const openPopup = async (context, extensionId) => {
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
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
  await expect(popup.locator('#state-logged-out')).toBeVisible();
  await expect(popup.locator('#open-login')).toBeVisible();
  await expect(popup.locator('#favorites')).toBeHidden();
  await expect(popup.locator('#now-playing')).toBeHidden();
  await expect(popup.locator('#error-message')).toBeHidden();
  expect(api.unexpected).toEqual([]);
});

test('expired session: AccuRadio still returns its default channel, but popup shows logged-out, not a list', async ({ api, context, extensionId }) => {
  api.loggedIn = false;
  api.favorites = [rawChannel('Five-Star Radio', 9)];
  const popup = await openPopup(context, extensionId);
  await expect(popup.locator('#state-logged-out')).toBeVisible();
  await expect(popup.locator('button.channel')).toHaveCount(0);
});

test('clicking #open-login opens a tab on www.accuradio.com', async ({ context, extensionId }) => {
  const popup = await openPopup(context, extensionId);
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
  await expect(popup.locator('#favorites button.channel')).toHaveText(['Twang', 'Bluegrass']);
  await expect(popup.locator('#state-logged-out')).toBeHidden();
  await expect(popup.locator('#now-playing')).toBeHidden();
  await expect(popup.locator('#error-message')).toBeHidden();
});

test('channel without art shows a colored initial tile, not a broken image', async ({ api, context, extensionId }) => {
  api.loggedIn = true;
  const noArt = { ...rawChannel('Zydeco', 3) };
  delete noArt.oldid;
  api.favorites = [noArt, rawChannel('Twang', 1)];
  const popup = await openPopup(context, extensionId);
  const noArtButton = popup.locator('button.channel', { hasText: 'Zydeco' });
  await expect(noArtButton).toBeVisible();
  await expect(noArtButton.locator('.tile')).toHaveAttribute('data-initial', 'Z');
  await expect(noArtButton.locator('img')).toHaveCount(0);
  expect(api.unexpected).toEqual([]);
});

test('channel art that fails to load falls back to the initial tile', async ({ api, context, extensionId }) => {
  loggedIn(api);
  const popup = await openPopup(context, extensionId);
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
  await popup.locator('button.channel', { hasText: 'Twang' }).click();

  await expect(popup.locator('#np-title')).toHaveText('Song a');
  await expect(popup.locator('#np-artist')).toHaveText('Artist a');
  await expect(popup.locator('#np-channel')).toHaveText('Twang');
  await expect(popup.locator('#np-art')).toHaveAttribute('src', 'https://cdn.accuradio.com/static/images/covers300/covers/a-f/a.jpg');
  await expect(popup.locator('#btn-playpause')).toHaveText('Pause');

  await popup.locator('#btn-playpause').click();
  await expect(popup.locator('#btn-playpause')).toHaveText('Play');
  await popup.locator('#btn-playpause').click();
  await expect(popup.locator('#btn-playpause')).toHaveText('Pause');

  await popup.locator('#btn-next').click();
  await expect(popup.locator('#np-title')).toHaveText('Song b');
  expect(api.unexpected).toEqual([]);
});

test('closing and reopening the popup shows the current now-playing state', async ({ api, context, extensionId }) => {
  loggedIn(api);
  api.playlist = [rawSong('a'), rawSong('b')];
  const first = await openPopup(context, extensionId);
  await first.locator('button.channel', { hasText: 'Bluegrass' }).click();
  await expect(first.locator('#np-title')).toHaveText('Song a');
  await first.locator('#btn-playpause').click();
  await expect(first.locator('#btn-playpause')).toHaveText('Play');
  await first.close();

  const second = await openPopup(context, extensionId);
  await expect(second.locator('#now-playing')).toBeVisible();
  await expect(second.locator('#np-title')).toHaveText('Song a');
  await expect(second.locator('#np-channel')).toHaveText('Bluegrass');
  await expect(second.locator('#btn-playpause')).toHaveText('Play');
});

test('now-playing still shows when reopened offline', async ({ api, context, extensionId }) => {
  loggedIn(api);
  api.playlist = [rawSong('a')];
  const first = await openPopup(context, extensionId);
  await first.locator('button.channel', { hasText: 'Twang' }).click();
  await expect(first.locator('#np-title')).toHaveText('Song a');
  await first.close();
  await context.setOffline(true);
  const second = await openPopup(context, extensionId);
  await expect(second.locator('#np-title')).toHaveText('Song a');
  await expect(second.locator('#error-message')).toBeVisible();
});

test('ad placeholder items are never shown in the popup', async ({ api, context, extensionId }) => {
  loggedIn(api);
  api.playlist = [rawAd(), rawAd(), rawSong('a'), rawAd(), rawSong('b')];
  const popup = await openPopup(context, extensionId);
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
  await popup.locator('button.channel', { hasText: 'Twang' }).click();
  await expect(popup.locator('#error-message')).toBeVisible();
  await expect(popup.locator('#error-message')).toContainText(/daily/i);
  await expect(popup.locator('#now-playing')).toBeHidden();

  api.playlist = [rawSong('a')];
  await popup.locator('button.channel', { hasText: 'Bluegrass' }).click();
  await expect(popup.locator('#np-title')).toHaveText('Song a');
  await expect(popup.locator('#error-message')).toBeHidden();
});

test('a failing playlist (HTTP/other error) shows #error-message', async ({ api, context, extensionId }) => {
  loggedIn(api);
  api.playlist = { status: 'error', reason: 'not_enough_songs' };
  const popup = await openPopup(context, extensionId);
  await popup.locator('button.channel', { hasText: 'Twang' }).click();
  await expect(popup.locator('#error-message')).toBeVisible();
  await expect(popup.locator('#error-message')).toContainText(/\S/);
});

test('offline popup shows #error-message', async ({ context, extensionId }) => {
  await context.setOffline(true);
  const popup = await openPopup(context, extensionId);
  await expect(popup.locator('#error-message')).toBeVisible();
  await expect(popup.locator('#error-message')).toContainText(/offline|connect/i);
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
