// Shared test helpers: recorded-shape API fixtures and a context-wide network stub.
// All network for tests goes to the local stub server below (see startStub); nothing reaches the real accuradio.com.

const fs = require("fs");
const https = require("https");
const path = require("path");

const AUDIO_HOST = 'https://d1qg6pckcqcdk0.cloudfront.net/';
// Stand-in for the playlist's `secondary` CDN (any *.cloudfront.net host passes the extension's URL validation).
const SECONDARY_HOST = 'secondary-stub.cloudfront.net';
const SECONDARY_BASE = `https://${SECONDARY_HOST}/`;

// Silent 8-bit mono PCM WAV (Playwright's Chromium cannot decode the real AAC/m4a files).
function wav(seconds = 30, rate = 8000) {
  const n = seconds * rate;
  const buf = Buffer.alloc(44 + n, 0x80);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate, 28); buf.writeUInt16LE(1, 32); buf.writeUInt16LE(8, 34);
  buf.write('data', 36); buf.writeUInt32LE(n, 40);
  return buf;
}

const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

const rawChannel = (name, n) => ({ _id: { $oid: `chan-${n}` }, oldid: n, andoid: 700 + n, name, disabled: false });
const rawSong = (name, extra = {}) => ({
  _id: { $oid: `id-${name}` },
  title: `Song ${name}`,
  track_artist: `Artist ${name}`,
  duration: 200,
  fn: `stub/${name}`,
  primary: AUDIO_HOST,
  album: { title: `Album ${name}`, cdcover: `/covers/a-f/${name}.jpg` },
  ...extra,
});
const rawAd = () => ({
  title: 'sweeper', track_artist: 'runspot', ad_source: 'adswizz',
  fn: 'https://www.accuradio.com/static/xml/blank.xml', fn_as: 'https://example.invalid/vast.xml',
});

const HOSTS = [
  "www.accuradio.com", "cdn.accuradio.com", "images.accuradio.com", "d1qg6pckcqcdk0.cloudfront.net",
  SECONDARY_HOST,
];

// Local HTTPS server standing in for AccuRadio and its CDNs. The browser maps those hostnames to it
// (see fixtures.js), because Playwright's context.route cannot intercept requests made by the
// extension's offscreen document (which is where the audio element and playlist fetch live).
// Every other host resolves to NOTFOUND, so nothing can reach the real network.
async function startStub(initial = {}) {
  const api = {
    loggedIn: false,
    accountId: 'stub-a',
    userStatusStatus: 200,
    userStatusDelay: 0,
    favoritesDelay: 0,
    favoritesStatus: 200,
    historyDelay: 0,
    favorites: [],
    playlist: [],          // array of raw items, or an object such as {status:'error', reason:'...'}, or fn(pathname)
    audioSeconds: 30,      // number, or fn(url) -> seconds
    failAudio: null,       // optional fn(url) -> true to answer a primary-CDN audio request with 404
    channelHistory: [],    // raw channels served as {user_channels: [...]} by GET /c/m/json/channel/?s=2014 (a non-array value is served as the body)
    channelHistoryStatus: 200, // HTTP status for that endpoint
    wwwRequests: [],       // every request to www.accuradio.com as {method, url}
    playlistDelay: 0,      // ms to hold each playlist response
    playlistResponses: 0,  // playlist responses actually sent
    secondaryRequests: [],
    audioRequests: [],
    playlistRequests: [],
    unexpected: [],
    ...initial,
  };
  const json = (res, body, status = 200) => {
    res.writeHead(status, { 'content-type': 'text/html', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  const delayedReply = (res, delay, reply) => {
    if (!delay) return reply();
    const timer = setTimeout(reply, delay);
    res.once('close', () => clearTimeout(timer));
  };
  const server = https.createServer(
    { key: fs.readFileSync(path.join(__dirname, 'certs', 'stub-key.pem')), cert: fs.readFileSync(path.join(__dirname, 'certs', 'stub-cert.pem')) },
    (req, res) => {
      const host = (req.headers.host || '').split(':')[0];
      const { pathname } = new URL(req.url, 'https://x');
      if (host === 'd1qg6pckcqcdk0.cloudfront.net' || host === SECONDARY_HOST) {
        const secondary = host === SECONDARY_HOST;
        (secondary ? api.secondaryRequests : api.audioRequests).push(req.url);
        if (!secondary && api.failAudio && api.failAudio(req.url)) {
          res.writeHead(404);
          return res.end();
        }
        const body = wav(typeof api.audioSeconds === 'function' ? api.audioSeconds(req.url) : api.audioSeconds);
        const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
        if (m) {
          const start = Number(m[1]);
          const end = m[2] ? Number(m[2]) : body.length - 1;
          res.writeHead(206, { 'content-type': 'audio/wav', 'accept-ranges': 'bytes',
            'content-range': `bytes ${start}-${end}/${body.length}`, 'content-length': end - start + 1 });
          return res.end(body.subarray(start, end + 1));
        }
        res.writeHead(200, { 'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'content-length': body.length });
        return res.end(body);
      }
      if (host === 'cdn.accuradio.com' || host === 'images.accuradio.com') {
        res.writeHead(200, { 'content-type': 'image/png' });
        return res.end(PNG_1PX);
      }
      if (host === 'www.accuradio.com') {
        api.wwwRequests.push({ method: req.method, url: req.url });
        if (pathname === '/c/m/json/channel/') {
          // Mirrors the real server: the site's History page loads with ?s=2014; other values are not used by the extension.
          if (api.channelHistoryStatus !== 200 || new URL(req.url, 'https://x').searchParams.get('s') !== '2014') {
            res.writeHead(api.channelHistoryStatus !== 200 ? api.channelHistoryStatus : 400);
            return res.end();
          }
          const reply = () => json(res, Array.isArray(api.channelHistory) ? { user_channels: api.channelHistory } : api.channelHistory);
          return api.historyDelay ? void setTimeout(reply, api.historyDelay) : reply();
        }
        if (pathname === '/listener/user-status/') {
          return delayedReply(res, api.userStatusDelay, () => json(res, { logged_in: api.loggedIn, unique_id: api.accountId }, api.userStatusStatus));
        }
        if (pathname === '/c/m/json/favorites/') {
          const reply = () => json(res, { status: 'ok', channels: api.favorites }, api.favoritesStatus);
          return delayedReply(res, api.favoritesDelay, reply);
        }
        if (pathname.startsWith('/playlist/json/')) {
          api.playlistRequests.push(req.url);
          const body = typeof api.playlist === 'function' ? api.playlist(pathname) : api.playlist;
          const reply = () => { api.playlistResponses++; json(res, body); };
          if (api.playlistDelay) return void setTimeout(reply, api.playlistDelay);
          return reply();
        }
        if (pathname.startsWith('/log-in')) {
          res.writeHead(200, { 'content-type': 'text/html' });
          return res.end('<title>stub login</title>');
        }
      }
      api.unexpected.push(`${host}${req.url}`);
      res.writeHead(404);
      res.end();
    });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  api.port = server.address().port;
  api.chromiumArgs = [
    `--host-resolver-rules=${HOSTS.map((h) => `MAP ${h} 127.0.0.1:${api.port}`).join(',')},MAP * ~NOTFOUND,EXCLUDE 127.0.0.1`,
    '--ignore-certificate-errors',
  ];
  api.close = () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); });
  return api;
}

// Send a runtime message from an extension page and return the response.
const send = (page, msg) => page.evaluate((m) => chrome.runtime.sendMessage(m), msg);

const openBrowse = (page) => page.locator('#btn-browse[aria-expanded="false"]').click();

async function evaluateOffscreen(page, expression) {
  const cdp = await page.context().newCDPSession(page);
  try {
    const { targetInfos } = await cdp.send('Target.getTargets');
    const url = new URL('offscreen.html', page.url()).href;
    const target = targetInfos.find((info) => info.url === url);
    if (!target) throw new Error('Offscreen target missing');
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: target.targetId });
    const response = new Promise((resolve) => {
      cdp.on('Target.receivedMessageFromTarget', (event) => {
        if (event.sessionId === sessionId) resolve(JSON.parse(event.message));
      });
    });
    await cdp.send('Target.sendMessageToTarget', {
      sessionId,
      message: JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }),
    });
    const { result, error } = await response;
    if (error || result.exceptionDetails) throw new Error(JSON.stringify(error || result.exceptionDetails));
    return result.result.value;
  } finally {
    await cdp.detach();
  }
}

// Stop the extension's service worker via CDP and return its stopped version record.
// Targets the extension's own worker by script URL (not "any worker"), first waits for that worker to
// be running or already stopped (so a worker still starting cannot race the stop), then waits for that
// same versionId to report "stopped". (Playwright keeps listing a stopped worker, so
// context.serviceWorkers() cannot be used to detect this.)
async function stopServiceWorker(context, page, timeoutMs = 10000) {
  const scriptURL = `chrome-extension://${new URL(page.url()).host}/background.js`;
  const cdp = await context.newCDPSession(page);
  const versions = new Map();
  cdp.on('ServiceWorker.workerVersionUpdated', ({ versions: list }) => {
    for (const v of list) versions.set(v.versionId, v);
  });
  await cdp.send('ServiceWorker.enable');
  const mine = () => [...versions.values()].filter((v) => v.scriptURL === scriptURL);
  const until = async (find, what) => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = find();
      if (found) return found;
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
      await new Promise((r) => setTimeout(r, 25));
    }
  };
  const settled = await until(() => mine().find((v) => v.runningStatus === 'running' || v.runningStatus === 'stopped'),
    'the extension service worker to be running or stopped');
  if (settled.runningStatus === 'stopped') return settled;
  await cdp.send('ServiceWorker.stopWorker', { versionId: settled.versionId });
  return until(() => mine().find((v) => v.versionId === settled.versionId && v.runningStatus === 'stopped'),
    'the extension service worker to stop');
}

module.exports = { stopServiceWorker, startStub, rawChannel, rawSong, rawAd, wav, send, openBrowse, evaluateOffscreen, AUDIO_HOST, SECONDARY_BASE };
