// SPIKE (throwaway): can AccuRadio be embedded in the popup iframe?
const { test } = require('./fixtures');

test('SPIKE embed accuradio in popup iframe', async ({ context, extensionId }) => {
  test.setTimeout(90000);
  const page = await context.newPage();
  const log = [];
  page.on('console', (m) => log.push(`console[${m.type()}]: ${m.text().slice(0, 200)}`));
  page.on('response', (r) => {
    const h = r.headers();
    if (r.request().resourceType() === 'document' || r.request().resourceType() === 'subdocument') {
      log.push(`resp ${r.status()} ${r.request().resourceType()} ${r.url().slice(0, 100)} xfo=${h['x-frame-options']} csp=${(h['content-security-policy'] || '').slice(0, 300)} cspro=${(h['content-security-policy-report-only'] || '').slice(0, 200)}`);
    }
  });
  page.on('requestfailed', (r) => log.push(`reqfailed ${r.url().slice(0, 100)} ${r.failure()?.errorText}`));
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await page.waitForTimeout(15000);
  const frames = page.frames().map((f) => f.url());
  log.push('frames: ' + JSON.stringify(frames));
  const fr = page.frames().find((f) => f.url().includes('accuradio.com'));
  if (fr) {
    try {
      log.push('frame title: ' + (await fr.title()));
      log.push('frame body text: ' + JSON.stringify((await fr.evaluate(() => document.body.innerText)).slice(0, 400)));
      const loginEls = await fr.evaluate(() => [...document.querySelectorAll('a,button')].filter((e) => /log ?in|sign ?in/i.test(e.textContent + (e.href || ''))).map((e) => e.tagName + ':' + e.textContent.trim().slice(0, 30) + ':' + (e.href || '')).slice(0, 10));
      log.push('login elements: ' + JSON.stringify(loginEls));
      log.push('frame cookie: ' + JSON.stringify(await fr.evaluate(() => document.cookie)).slice(0, 200));
    } catch (e) { log.push('frame eval error ' + e.message); }
  } else log.push('NO accuradio frame');
  await page.screenshot({ path: 'test-results/spike.png' });
  const cookies = await context.cookies();
  log.push('cookies: ' + JSON.stringify(cookies.filter((c) => c.domain.includes('accuradio')).map((c) => ({ n: c.name, d: c.domain, ss: c.sameSite, sec: c.secure, pk: c.partitionKey }))));
  console.log('\n' + log.join('\n'));
});
