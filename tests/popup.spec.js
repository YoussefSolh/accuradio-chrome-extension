const { test, expect } = require('./fixtures');

test('popup page loads with title "AccuRadio Login"', async ({ context, extensionId }) => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(page).toHaveTitle('AccuRadio Login');
});

const LOGIN_URL = 'https://www.accuradio.com/log-in';
const stubAccuradio = (context) =>
  context.route('https://www.accuradio.com/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<title>stub</title>' }));

test('clicking #login-button opens a tab on www.accuradio.com', async ({ context, extensionId }) => {
  await stubAccuradio(context);
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  const [newPage] = await Promise.all([
    context.waitForEvent('page'),
    popup.locator('#login-button').click(),
  ]);
  await expect(newPage).toHaveURL(LOGIN_URL);
  expect(newPage.url()).toBe(LOGIN_URL);
  await expect(popup.locator('#error-message')).toBeHidden();
});

test('clicking #login-button twice does not open a duplicate tab', async ({ context, extensionId }) => {
  await stubAccuradio(context);
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  let created = 0;
  context.on('page', () => created++);
  const first = context.waitForEvent('page');
  await popup.locator('#login-button').click();
  const loginTab = await first;
  await expect(loginTab).toHaveURL(LOGIN_URL);
  await popup.locator('#login-button').click();
  // Let the second click's handler settle: a round-trip to the popup's JS and the extension worker.
  await popup.evaluate(() => new Promise((r) => requestAnimationFrame(() => r())));
  await popup.evaluate(() => chrome.tabs.query({}));
  await expect.poll(() => created, { intervals: [100], timeout: 1000 }).toBe(1);
  expect(context.pages().filter((p) => p.url().startsWith(LOGIN_URL)).length).toBe(1);
});

test('offline popup shows #error-message', async ({ context, extensionId }) => {
  await context.setOffline(true);
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(popup.locator('#error-message')).toBeVisible();
  await expect(popup.locator('#error-message')).toContainText(/offline|connect/i);
});
