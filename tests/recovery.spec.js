const { test, expect } = require('./fixtures');
const { rawSong, send, evaluateOffscreen } = require('./helpers');

const CHANNEL = { id: 'chan-1', andoid: 701, title: 'Twang', art: 'https://images.accuradio.com/tiles/default/1.jpg' };

async function hostPage(context, extensionId) {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  return page;
}
const state = (page) => send(page, { type: 'getState' });
const expectStatus = (page, status) =>
  expect.poll(async () => (await state(page)).status, { timeout: 15000 }).toBe(status);

// A paused player whose offscreen document is still listed by Chrome but no longer answers messages
// (what a long idle can leave behind) must not wedge the extension until the browser restarts.
test('an unresponsive offscreen document is replaced and the saved track is shown', async ({ api, context, extensionId }) => {
  api.playlist = [rawSong('a'), rawSong('b')];
  const page = await hostPage(context, extensionId);
  await send(page, { type: 'play', channel: CHANNEL });
  await expectStatus(page, 'playing');
  await send(page, { type: 'pause' });
  await expectStatus(page, 'paused');
  const { track } = await state(page);

  await evaluateOffscreen(page, 'Messages.isTrustedSender = () => false');

  const popup = await hostPage(context, extensionId);
  await expect(popup.locator('#now-playing')).toContainText('Song a', { timeout: 15000 });
  expect(await state(popup)).toMatchObject({ status: 'paused', channel: CHANNEL, track, error: null });
  await popup.getByRole('button', { name: 'Play', exact: true }).click();
  await expectStatus(popup, 'playing');
  expect((await state(popup)).channel).toEqual(CHANNEL);
  await send(popup, { type: 'next' });
  await expectStatus(popup, 'playing');
  expect(api.unexpected).toEqual([]);
});

test('Play on a channel still works when the offscreen document stopped answering', async ({ api, context, extensionId }) => {
  api.playlist = [rawSong('a')];
  const page = await hostPage(context, extensionId);
  await send(page, { type: 'play', channel: CHANNEL });
  await expectStatus(page, 'playing');
  await evaluateOffscreen(page, 'Messages.isTrustedSender = () => false');
  await send(page, { type: 'play', channel: CHANNEL });
  await expectStatus(page, 'playing');
  expect(api.unexpected).toEqual([]);
});

// After an error the saved track must not come back as "paused" once Chrome reaps the offscreen document.
test('a playlist error is not replaced by the older saved track when the document is gone', async ({ api, context, extensionId }) => {
  api.playlist = [rawSong('a')];
  const page = await hostPage(context, extensionId);
  await send(page, { type: 'play', channel: CHANNEL });
  await expectStatus(page, 'playing');

  api.playlist = { reason: 'exceeded_daily_limits' };
  await send(page, { type: 'next' });
  await expectStatus(page, 'error');
  await expect.poll(() => page.evaluate(async () => (await chrome.storage.session.get('lastPlayback')).lastPlayback ?? null)).toBeNull();

  await page.evaluate(() => chrome.offscreen.closeDocument());
  expect(await state(page)).toMatchObject({ status: 'idle', track: null });
});

// A resume still buffering reports 'paused'; a pause (e.g. the media key) in that window must hold playback.
test('a pause while a resume is still buffering is honoured', async ({ api, context, extensionId }) => {
  api.playlist = [rawSong('a')];
  const page = await hostPage(context, extensionId);
  await send(page, { type: 'play', channel: CHANNEL });
  await expectStatus(page, 'playing');
  await send(page, { type: 'pause' });
  await expectStatus(page, 'paused');

  await evaluateOffscreen(page, 'audio.play = () => new Promise(() => {}); resume(); holding');
  expect(await evaluateOffscreen(page, 'holding')).toBe(false);
  await send(page, { type: 'pause' });
  expect(await evaluateOffscreen(page, 'holding')).toBe(true);
  expect(await state(page)).toMatchObject({ status: 'paused' });
});
