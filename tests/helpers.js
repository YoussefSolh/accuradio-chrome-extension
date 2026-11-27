// Shared test helpers: recorded-shape API fixtures and a context-wide network stub.
// All network for tests goes to the local stub server below (see startStub); nothing reaches the real accuradio.com.

const fs = require("fs");
const https = require("https");
const path = require("path");

const AUDIO_HOST = 'https://d1qg6pckcqcdk0.cloudfront.net/';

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
const rawSong = (name) => ({
  _id: { $oid: `id-${name}` },
  title: `Song ${name}`,
  track_artist: `Artist ${name}`,
  duration: 200,
  fn: `stub/${name}`,
  primary: AUDIO_HOST,
  album: { title: `Album ${name}`, cdcover: `/covers/a-f/${name}.jpg` },
});
const rawAd = () => ({
  title: 'sweeper', track_artist: 'runspot', ad_source: 'adswizz',
  fn: 'https://www.accuradio.com/static/xml/blank.xml', fn_as: 'https://example.invalid/vast.xml',
});

const HOSTS = [
  "www.accuradio.com", "cdn.accuradio.com", "images.accuradio.com", "d1qg6pckcqcdk0.cloudfront.net",
];

// Local HTTPS server standing in for AccuRadio and its CDNs. The browser maps those hostnames to it
// (see fixtures.js), because Playwright's context.route cannot intercept requests made by the
// extension's offscreen document (which is where the audio element and playlist fetch live).
// Every other host resolves to NOTFOUND, so nothing can reach the real network.
async function startStub(initial = {}) {
  const api = {
    loggedIn: false,
    favorites: [],
    playlist: [],          // array of raw items, or an object such as {status:'error', reason:'...'}, or fn(pathname)
    audioSeconds: 30,
    audioRequests: [],
    playlistRequests: [],
    unexpected: [],
    ...initial,
  };
  const json = (res, body) => {
    res.writeHead(200, { 'content-type': 'text/html' }); // the real API labels JSON as text/html
    res.end(JSON.stringify(body));
  };
  const server = https.createServer(
    { key: fs.readFileSync(path.join(__dirname, 'certs', 'stub-key.pem')), cert: fs.readFileSync(path.join(__dirname, 'certs', 'stub-cert.pem')) },
    (req, res) => {
      const host = (req.headers.host || '').split(':')[0];
      const { pathname } = new URL(req.url, 'https://x');
      if (host === 'd1qg6pckcqcdk0.cloudfront.net') {
        api.audioRequests.push(req.url);
        const body = wav(api.audioSeconds);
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
        if (pathname === '/listener/user-status/') return json(res, { logged_in: api.loggedIn });
        if (pathname === '/c/m/json/favorites/') return json(res, { status: 'ok', channels: api.favorites });
        if (pathname.startsWith('/playlist/json/')) {
          api.playlistRequests.push(req.url);
          return json(res, typeof api.playlist === 'function' ? api.playlist(pathname) : api.playlist);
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

// Stop the extension service worker via CDP and resolve once Chromium reports it stopped.
// (Playwright keeps listing the stopped worker, so context.serviceWorkers() cannot be used to detect this.)
async function stopServiceWorker(context, page) {
  const cdp = await context.newCDPSession(page);
  const versions = new Map();
  let onUpdate;
  const stopped = new Promise((resolve) => { onUpdate = resolve; });
  cdp.on("ServiceWorker.workerVersionUpdated", ({ versions: list }) => {
    for (const v of list) {
      versions.set(v.versionId, v);
      if (v.runningStatus === "stopped") onUpdate();
    }
  });
  await cdp.send("ServiceWorker.enable");
  await new Promise((r) => setTimeout(r, 300));
  for (const v of versions.values()) {
    if (v.runningStatus === "running") await cdp.send("ServiceWorker.stopWorker", { versionId: v.versionId });
  }
  await stopped;
}

module.exports = { stopServiceWorker, startStub, rawChannel, rawSong, rawAd, wav, send, AUDIO_HOST };
