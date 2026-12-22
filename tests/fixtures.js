const base = require('@playwright/test');
const path = require('path');
const os = require('os');
const fs = require('fs');
const { startStub } = require('./helpers');

const extensionPath = path.join(__dirname, '..', 'extension');

const test = base.test.extend({
  // Local stand-in for accuradio.com and its CDNs; tests set api.loggedIn / favorites / playlist.
  api: async ({}, use) => {
    const api = await startStub();
    await use(api);
    // A tab opened on the stub host makes the browser fetch its favicon on its own; that is not extension traffic.
    const unexpected = api.unexpected.filter((u) => !u.endsWith('/favicon.ico'));
    await api.close();
    base.expect(unexpected).toEqual([]);
  },
  context: async ({ api }, use) => {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-ext-'));
    const context = await base.chromium.launchPersistentContext(userDataDir, {
      headless: false,
      args: [
        `--disable-extensions-except=${extensionPath}`,
        `--load-extension=${extensionPath}`,
        ...api.chromiumArgs,
      ],
    });
    await use(context);
    await context.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  },
  extensionId: async ({ context }, use) => {
    let [worker] = context.serviceWorkers();
    if (!worker) worker = await context.waitForEvent('serviceworker');
    await use(worker.url().split('/')[2]);
  },
});

module.exports = { test, expect: base.expect };
