const fs = require('fs');
const os = require('os');
const path = require('path');
const { chromium } = require('@playwright/test');
const { test, expect } = require('./fixtures');
const { rawSong, send } = require('./helpers');

const extensionPath = path.join(__dirname, '..', 'extension');
const CHANNEL = { id: 'chan-1', andoid: 701, title: 'Twang', art: 'https://images.accuradio.com/tiles/default/1.jpg' };

test('closing the browser clears the last played song but keeps the volume', async ({ api }) => {
  api.playlist = [rawSong('a')];
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-restart-'));
  const open = async () => {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`, ...api.chromiumArgs],
    });
    let [worker] = context.serviceWorkers();
    if (!worker) worker = await context.waitForEvent('serviceworker');
    const page = await context.newPage();
    await page.goto(`chrome-extension://${worker.url().split('/')[2]}/popup.html`);
    return { context, page };
  };
  const opened = [];
  try {
    const first = await open();
    opened.push(first.context);
    await send(first.page, { type: 'volume', value: 0.4 });
    await send(first.page, { type: 'play', channel: CHANNEL });
    await expect.poll(() => first.page.evaluate(async () =>
      (await chrome.storage.session.get('lastPlayback')).lastPlayback?.track.title)).toBe('Song a');
    await first.context.close();

    const second = await open();
    opened.push(second.context);
    expect(await send(second.page, { type: 'getState' }))
      .toMatchObject({ status: 'idle', channel: null, track: null, volume: 0.4 });
    await expect(second.page.locator('#now-playing')).toContainText('Nothing playing');
    await second.context.close();
  } finally {
    await Promise.all(opened.map((c) => c.close().catch(() => {})));
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});
