const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createClient, isTrustedUrl, trackAudioUrl, trackSecondaryUrl, trackArtUrl, isAd, DailyLimitError, ApiError,
} = require('../../extension/lib/accuradio.js');

// Recorded-shape fixtures (see docs/superpowers/specs/recon-accuradio-api.md). The API answers
// with content-type text/html, so fakes return the JSON as text.
const song = (name, extra = {}) => ({
  _id: { $oid: `id-${name}` },
  title: `Song ${name}`,
  track_artist: `Artist ${name}`,
  duration: 260.5,
  fn: `twang/${name}`,
  primary: 'https://d1qg6pckcqcdk0.cloudfront.net/',
  secondary: 'https://accuradiom4a32.accuradio1.netdna-cdn.com/',
  album: { title: `Album ${name}`, cdcover: `/covers/a-f/${name}.JPG`, year: 2020 },
  ...extra,
});
const ad = (extra = {}) => ({
  title: 'sweeper',
  track_artist: 'runspot',
  ad_source: 'adswizz',
  fn: 'https://www.accuradio.com/static/xml/blank.xml',
  fn_as: 'https://example.invalid/vast.xml',
  ...extra,
});

function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    const key = Object.keys(routes).find((k) => url.includes(k));
    if (!key) throw new Error(`unexpected fetch ${url}`);
    const r = routes[key];
    const body = typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
    return { ok: (r.status ?? 200) < 400, status: r.status ?? 200, text: async () => body };
  };
  fn.calls = calls;
  return fn;
}

test('getUserStatus: anonymous response is loggedIn false', async () => {
  const f = fakeFetch({ '/listener/user-status/': { body: { logged_in: false } } });
  assert.deepEqual(await createClient(f).getUserStatus(), { loggedIn: false });
  assert.equal(f.calls[0].url, 'https://www.accuradio.com/listener/user-status/');
  assert.equal(f.calls[0].init.credentials, 'include');
});

test('getUserStatus: logged-in response is loggedIn true', async () => {
  const f = fakeFetch({ '/listener/user-status/': { body: { logged_in: true, username: 'x', unique_id: 'u' } } });
  assert.deepEqual(await createClient(f).getUserStatus(), { loggedIn: true });
});

test('getUserStatus: non-JSON or HTTP error throws ApiError', async () => {
  await assert.rejects(
    createClient(fakeFetch({ '/user-status/': { body: '<html>shell</html>' } })).getUserStatus(), ApiError);
  await assert.rejects(
    createClient(fakeFetch({ '/user-status/': { status: 500, body: '{}' } })).getUserStatus(), ApiError);
});

test('getFavorites maps channels to {id, andoid, title, art}', async () => {
  const f = fakeFetch({
    '/c/m/json/favorites/': {
      body: {
        status: 'ok',
        channels: [
          { _id: { $oid: '5881365fab53e36031dbead9' }, oldid: 4605, andoid: 769, name: 'Five-Star Radio', description: 'd' },
          { _id: { $oid: 'abc' }, oldid: 12, andoid: 779, name: 'Twang' },
        ],
      },
    },
  });
  const channels = await createClient(f).getFavorites();
  assert.deepEqual(channels, [
    { id: '5881365fab53e36031dbead9', andoid: 769, title: 'Five-Star Radio', art: 'https://images.accuradio.com/tiles/default/4605.jpg' },
    { id: 'abc', andoid: 779, title: 'Twang', art: 'https://images.accuradio.com/tiles/default/12.jpg' },
  ]);
  assert.equal(f.calls[0].init.credentials, 'include');
});

test('getFavorites: missing channels array yields []; bad status throws ApiError', async () => {
  assert.deepEqual(await createClient(fakeFetch({ '/favorites/': { body: { status: 'ok' } } })).getFavorites(), []);
  await assert.rejects(createClient(fakeFetch({ '/favorites/': { body: { status: 'error' } } })).getFavorites(), ApiError);
});

test('getPlaylist filters ad placeholders and maps tracks', async () => {
  const f = fakeFetch({ '/playlist/json/': { body: [ad(), song('one'), ad({ ad_source: 'runspot', fn_as: undefined }), song('two')] } });
  const tracks = await createClient(f).getPlaylist({ id: 'chan1', andoid: 779, title: 'Twang' });
  assert.equal(f.calls[0].url, 'https://www.accuradio.com/playlist/json/chan1/?ando=779');
  assert.equal(f.calls[0].init.credentials, 'include');
  assert.deepEqual(tracks.map((t) => t.title), ['Song one', 'Song two']);
  assert.deepEqual(tracks[0], {
    title: 'Song one',
    artist: 'Artist one',
    album: 'Album one',
    duration: 260.5,
    year: 2020,
    audioUrl: 'https://d1qg6pckcqcdk0.cloudfront.net/twang/one.m4a',
    secondaryUrl: 'https://accuradiom4a32.accuradio1.netdna-cdn.com/twang/one.m4a',
    artUrl: 'https://cdn.accuradio.com/static/images/covers300/covers/a-f/one.jpg',
  });
});

test('getPlaylist: exceeded_daily_limits throws DailyLimitError', async () => {
  const f = fakeFetch({ '/playlist/json/': { body: { status: 'error', reason: 'exceeded_daily_limits' } } });
  const err = await createClient(f).getPlaylist({ id: 'c', andoid: 1 }).catch((e) => e);
  assert.ok(err instanceof DailyLimitError);
  assert.ok(err instanceof ApiError);
});

test('getPlaylist: other error reasons throw ApiError carrying the reason', async () => {
  const f = fakeFetch({ '/playlist/json/': { body: { status: 'error', reason: 'not_enough_songs' } } });
  const err = await createClient(f).getPlaylist({ id: 'c', andoid: 1 }).catch((e) => e);
  assert.ok(err instanceof ApiError);
  assert.ok(!(err instanceof DailyLimitError));
  assert.equal(err.reason, 'not_enough_songs');
});

test('getPlaylist: a playlist of only ads yields []', async () => {
  const f = fakeFetch({ '/playlist/json/': { body: [ad(), ad()] } });
  assert.deepEqual(await createClient(f).getPlaylist({ id: 'c', andoid: 1 }), []);
});

test('URL builders', () => {
  assert.equal(trackAudioUrl(song('x')), 'https://d1qg6pckcqcdk0.cloudfront.net/twang/x.m4a');
  assert.equal(trackAudioUrl(song('x', { primary: undefined })), 'https://d1qg6pckcqcdk0.cloudfront.net/twang/x.m4a');
  assert.equal(trackArtUrl(song('x')), 'https://cdn.accuradio.com/static/images/covers300/covers/a-f/x.jpg');
  assert.equal(trackArtUrl(song('x', { album: { title: 'a' } })), null);
  assert.equal(trackArtUrl({ title: 'no album' }), null);
});

test('isAd recognises runspot/ad_source/blank.xml items and not songs', () => {
  assert.equal(isAd(ad()), true);
  assert.equal(isAd({ track_artist: 'runspot' }), true);
  assert.equal(isAd({ title: 'x', fn: 'https://www.accuradio.com/static/xml/blank.xml' }), true);
  assert.equal(isAd(song('x')), false);
});

test('getFavorites art falls back oldid -> uoldid -> null (never "undefined.jpg")', async () => {
  const f = fakeFetch({
    '/c/m/json/favorites/': {
      body: {
        status: 'ok',
        channels: [
          { _id: { $oid: 'a' }, uoldid: 77, andoid: 1, name: 'User Made' },
          { _id: { $oid: 'b' }, oldid: 5, uoldid: 77, andoid: 2, name: 'Both' },
          { _id: { $oid: 'c' }, andoid: 3, name: 'Neither' },
        ],
      },
    },
  });
  const channels = await createClient(f).getFavorites();
  assert.deepEqual(channels.map((c) => c.art), [
    'https://images.accuradio.com/tiles/default/77.jpg',
    'https://images.accuradio.com/tiles/default/5.jpg',
    null,
  ]);
});

test('trackAudioUrl only trusts an https accuradio.com / cloudfront.net primary, else the default CDN', () => {
  const DEFAULT = 'https://d1qg6pckcqcdk0.cloudfront.net/twang/x.m4a';
  const ok = (primary, expected) => assert.equal(trackAudioUrl(song('x', { primary })), expected);
  ok('https://d1qg6pckcqcdk0.cloudfront.net/', DEFAULT);
  ok('https://d2abcdef.cloudfront.net/', 'https://d2abcdef.cloudfront.net/twang/x.m4a');
  ok('https://audio.accuradio.com/', 'https://audio.accuradio.com/twang/x.m4a');
  ok('https://www.accuradio.com/', 'https://www.accuradio.com/twang/x.m4a');
  ok('https://d2abcdef.cloudfront.net', 'https://d2abcdef.cloudfront.net/twang/x.m4a');
  for (const bad of [
    'http://d2abcdef.cloudfront.net/', 'https://evil.example/', 'https://accuradio.com.evil.example/',
    'https://evilaccuradio.com/', 'https://cloudfront.net.evil.example/', 'javascript:alert(1)', 'not a url', '',
    'https://user:pw@evil.example/', 42, {},
  ]) ok(bad, DEFAULT);
});

test('trackSecondaryUrl applies the same validation and is null when absent or untrusted', () => {
  assert.equal(trackSecondaryUrl(song('x')), 'https://accuradiom4a32.accuradio1.netdna-cdn.com/twang/x.m4a');
  assert.equal(trackSecondaryUrl(song('x', { secondary: 'https://d9.cloudfront.net/' })), 'https://d9.cloudfront.net/twang/x.m4a');
  assert.equal(trackSecondaryUrl(song('x', { secondary: undefined })), null);
  assert.equal(trackSecondaryUrl(song('x', { secondary: 'https://evil.example/' })), null);
  assert.equal(trackSecondaryUrl(song('x', { secondary: 'http://d9.cloudfront.net/' })), null);
});

// Shaped exactly like docs/superpowers/specs/recon-accuradio-history.md: no timestamp, no channel, no `primary`.
const historyItem = (name, extra = {}) => ({
  _id: { $oid: `h-${name}` }, title: `Song ${name}`, track_artist: `Artist ${name}`, artist: { $oid: 'a1' }, oldid: 1234,
  duration: 201.7, fn: `classicrock/${name}`,
  album: { _id: { $oid: 'al1' }, asin: 'B000', year: 1977, cdcover: `/covers/a-f/${name}.JPG`, label: 'Label' },
  composer: { _id: { $oid: 'c1' }, display: 'C', value: 'c' },
  ...extra,
});

test('getSiteHistory GETs /listener/track-history/ with credentials and maps tracks (default CDN, art, album, year)', async () => {
  const f = fakeFetch({ '/listener/track-history/': { body: [historyItem('x'), historyItem('y', { album: undefined })] } });
  const tracks = await createClient(f).getSiteHistory();
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, 'https://www.accuradio.com/listener/track-history/?l=32'); // without l the server returns only 5; 32 is its cap
  assert.equal(f.calls[0].init.credentials, 'include');
  assert.equal(f.calls[0].init.method, undefined); // plain GET
  assert.deepEqual(tracks[0], {
    title: 'Song x', artist: 'Artist x', album: '', duration: 201.7, year: 1977, // history items carry no album title
    audioUrl: 'https://d1qg6pckcqcdk0.cloudfront.net/classicrock/x.m4a', secondaryUrl: null,
    artUrl: 'https://cdn.accuradio.com/static/images/covers300/covers/a-f/x.jpg',
  });
  assert.deepEqual(tracks.map((t) => t.title), ['Song x', 'Song y']);
  assert.equal(tracks[1].artUrl, null);
  assert.equal(tracks[1].year, null);
});

test('getSiteHistory: empty array is [], non-array/bad responses throw ApiError, items without fn are dropped', async () => {
  assert.deepEqual(await createClient(fakeFetch({ '/track-history/': { body: [] } })).getSiteHistory(), []);
  for (const body of [{ status: 'error' }, 'nope', null, { 0: 1 }]) {
    await assert.rejects(createClient(fakeFetch({ '/track-history/': { body } })).getSiteHistory(), ApiError);
  }
  await assert.rejects(createClient(fakeFetch({ '/track-history/': { status: 500, body: '{}' } })).getSiteHistory(), ApiError);
  await assert.rejects(createClient(fakeFetch({ '/track-history/': { body: '<html>' } })).getSiteHistory(), ApiError);
  const tracks = await createClient(fakeFetch({ '/track-history/': { body: [historyItem('x', { fn: undefined }), historyItem('ok')] } })).getSiteHistory();
  assert.deepEqual(tracks.map((t) => t.title), ['Song ok']);
});

test('isTrustedUrl accepts only https urls on trusted hosts', () => {
  assert.equal(isTrustedUrl('https://d1qg6pckcqcdk0.cloudfront.net/a/b.m4a'), true);
  assert.equal(isTrustedUrl('https://cdn.accuradio.com/x.jpg'), true);
  for (const bad of ['http://d1qg6pckcqcdk0.cloudfront.net/a.m4a', 'https://evil.example/a.m4a', 'javascript:1', 7, null, '']) {
    assert.equal(isTrustedUrl(bad), false);
  }
});
