const { test, expect } = require('./fixtures');

test('popup page loads with title "AccuRadio Login"', async ({ context, extensionId }) => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(page).toHaveTitle('AccuRadio Login');
});
