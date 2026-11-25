const { test, expect } = require('./fixtures');

test('popup page loads with title "AccuRadio Login"', async ({ context, extensionId }) => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(page).toHaveTitle('AccuRadio Login');
});

const LOGIN_HOST = 'www.accuradio.com';
const accuPages = (context) => context.pages().filter((p) => p.url().includes(LOGIN_HOST));

test('clicking #login-button opens a tab on www.accuradio.com', async ({ context, extensionId }) => {
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  const newPage = context.waitForEvent('page');
  await popup.locator('#login-button').click();
  await newPage;
  await expect.poll(() => accuPages(context).length).toBe(1);
  expect(new URL(accuPages(context)[0].url()).host).toBe(LOGIN_HOST);
  await expect(popup.locator('#error-message')).toBeHidden();
});

test('clicking #login-button twice does not open a duplicate tab', async ({ context, extensionId }) => {
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await popup.locator('#login-button').click();
  await expect.poll(() => accuPages(context).length).toBe(1);
  await popup.locator('#login-button').click();
  await popup.waitForTimeout(2000);
  expect(accuPages(context).length).toBe(1);
});

test('offline popup shows #error-message', async ({ context, extensionId }) => {
  await context.setOffline(true);
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(popup.locator('#error-message')).toBeVisible();
  await expect(popup.locator('#error-message')).toContainText(/offline|connect/i);
});
