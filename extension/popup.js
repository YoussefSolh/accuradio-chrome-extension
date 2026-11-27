const LOGIN_URL = 'https://www.accuradio.com/log-in';
const OFFLINE_MESSAGE = 'You appear to be offline. Connect to the internet and try again.';
const UNAVAILABLE_MESSAGE = 'AccuRadio did not respond as expected. Try again later.';
const TABS = ['favorites', 'history', 'played'];

const client = AccuRadio.createClient((url, init) => fetch(url, init));
const $ = (id) => document.getElementById(id);

let playerState = { status: 'idle', channel: null, track: null, error: null, volume: 0.7, muted: false };
let apiError = null;
let loadId = 0;
let sliding = false;
let played = [];

function renderError() {
  const message = (playerState.status === 'error' && playerState.error && playerState.error.message) || apiError;
  $('error-message').textContent = message || '';
  $('error-message').hidden = !message;
}

function setStatus(loggedIn) {
  const el = $('status');
  el.hidden = loggedIn === null;
  el.classList.toggle('on', loggedIn === true);
  el.textContent = loggedIn ? 'Signed in' : 'Signed out';
}

function renderVolume() {
  const { volume = 0.7, muted = false } = playerState;
  const mute = $('btn-mute');
  mute.dataset.muted = String(muted);
  mute.setAttribute('aria-label', muted ? 'Unmute' : 'Mute');
  if (!sliding) {
    const slider = $('volume');
    slider.value = String(Math.round(volume * 100));
    slider.style.setProperty('--fill', `${slider.value}%`);
  }
}

function renderPlayer() {
  const { status, channel, track } = playerState;
  const active = status === 'loading' || status === 'playing' || status === 'paused';
  $('now-playing').hidden = !active;
  if (active) {
    $('np-title').textContent = track ? track.title : '';
    $('np-artist').textContent = track ? track.artist : '';
    $('np-channel').textContent = channel ? channel.title : (track ? 'From your history' : '');
    const art = $('np-art');
    if (track && track.artUrl) art.src = track.artUrl;
    else art.removeAttribute('src');
    art.hidden = !(track && track.artUrl);
    $('np-spinner').hidden = !(status === 'loading' && !track);
    const paused = status === 'paused';
    $('btn-playpause').setAttribute('aria-label', paused ? 'Play' : 'Pause');
    $('btn-playpause').dataset.state = paused ? 'paused' : 'playing';
    renderVolume();
  }
  for (const button of document.querySelectorAll('button.channel')) {
    const current = active && !!channel && button.dataset.channelId === channel.id;
    button.classList.toggle('current', current);
    button.classList.toggle('playing', current && status === 'playing');
  }
  renderError();
}

function setPlayerState(state) {
  // Ignore a snapshot older than the one already shown (see `rev` in offscreen.js).
  const stale = state && typeof state.rev === 'number' && typeof playerState.rev === 'number' && state.rev < playerState.rev;
  if (state && state.status && !stale) playerState = state;
  renderPlayer();
}

const SEND_RETRIES = 2;
const SEND_RETRY_DELAY_MS = 250;

// The service worker may still be waking up, in which case Chrome rejects with 'Receiving end does not exist'.
async function sendWithRetry(msg) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await chrome.runtime.sendMessage(msg);
    } catch (err) {
      const waking = /Receiving end does not exist/i.test(String(err && err.message));
      if (!waking || attempt >= SEND_RETRIES) throw err;
      await new Promise((resolve) => setTimeout(resolve, SEND_RETRY_DELAY_MS));
    }
  }
}

async function command(msg) {
  try {
    setPlayerState(await sendWithRetry(msg));
  } catch {
    apiError = UNAVAILABLE_MESSAGE;
    renderError();
  }
}

function tileHue(title) {
  let h = 0;
  for (const ch of String(title)) h = (h * 31 + ch.codePointAt(0)) % 360;
  return h;
}

// Art tile: a colored tile with the title's initial, covered by the image when it loads.
function makeTile(title, art) {
  const tile = document.createElement('span');
  tile.className = 'tile';
  tile.style.setProperty('--hue', tileHue(title));
  tile.dataset.initial = (String(title).trim()[0] || '?').toUpperCase();
  if (art) {
    const img = document.createElement('img');
    img.alt = '';
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', () => img.remove());
    img.src = art;
    tile.append(img);
  }
  return tile;
}

function makeEqualizer() {
  const eq = document.createElement('span');
  eq.className = 'eq';
  eq.setAttribute('aria-hidden', 'true');
  eq.append(document.createElement('i'), document.createElement('i'), document.createElement('i'));
  return eq;
}

function playChannel(channel) {
  setPlayerState({ status: 'loading', channel, track: null, error: null, volume: playerState.volume, muted: playerState.muted, rev: playerState.rev });
  command({ type: 'play', channel });
}

function playTrackDirectly(track) {
  setPlayerState({ status: 'loading', channel: null, track, error: null, volume: playerState.volume, muted: playerState.muted, rev: playerState.rev });
  command({ type: 'playTrack', track });
}

// ---- History tab: the account's song history from AccuRadio (read-only) ----
let historyLoadId = 0;

function showHistory(part) {
  $('history-loading').hidden = part !== 'loading';
  $('history-logged-out').hidden = part !== 'loggedOut';
  $('history-error').hidden = part !== 'error';
  $('history-empty').hidden = part !== 'empty';
  if (part !== 'list') $('history-list').replaceChildren();
}

const REPLAY_ICON = 'M8 5.5v13a.8.8 0 0 0 1.2.7l10.5-6.5a.8.8 0 0 0 0-1.4L9.2 4.8A.8.8 0 0 0 8 5.5Z';

function renderSiteHistory(tracks) {
  if (!tracks.length) return showHistory('empty');
  showHistory('list');
  const list = $('history-list');
  for (const track of tracks) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'history-item';
    const text = document.createElement('span');
    text.className = 'played-text';
    const detail = [track.album, track.year].filter(Boolean).join(' · ');
    for (const [cls, value] of [['h-title', track.title], ['h-artist', track.artist], ['h-meta', detail]]) {
      if (!value) continue;
      const line = document.createElement('div');
      line.className = cls;
      line.textContent = value;
      text.append(line);
    }
    const replay = document.createElement('span');
    replay.className = 'replay';
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', REPLAY_ICON);
    svg.append(path);
    const label = document.createElement('span');
    label.className = 'sr-only';
    label.textContent = 'Replay';
    replay.append(svg, label);
    row.append(makeTile(track.title, track.artUrl), text, replay);
    row.addEventListener('click', () => playTrackDirectly(track));
    list.append(row);
  }
}

async function loadSiteHistory() {
  const mine = ++historyLoadId;
  showHistory('loading');
  try {
    if (!navigator.onLine) throw new TypeError('offline');
    const { loggedIn } = await client.getUserStatus();
    if (mine !== historyLoadId) return;
    if (!loggedIn) return showHistory('loggedOut');
    const tracks = await client.getSiteHistory();
    if (mine !== historyLoadId) return;
    renderSiteHistory(tracks);
  } catch (err) {
    if (mine !== historyLoadId) return;
    $('history-error').textContent = err instanceof AccuRadio.ApiError ? UNAVAILABLE_MESSAGE : OFFLINE_MESSAGE;
    showHistory('error');
  }
}

function renderFavorites(channels) {
  const list = $('favorites');
  list.replaceChildren();
  for (const channel of channels) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'channel';
    button.dataset.channelId = channel.id;
    const tile = makeTile(channel.title, channel.art);
    tile.append(makeEqualizer());
    const label = document.createElement('span');
    label.textContent = channel.title;
    button.append(tile, label);
    button.addEventListener('click', () => playChannel(channel));
    list.append(button);
  }
  $('favorites-empty').hidden = channels.length > 0;
  $('favorites-section').hidden = false;
  renderPlayer();
}

function relativeTime(ts, now = Date.now()) {
  const minutes = Math.floor(Math.max(0, now - ts) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} d ago`;
}

function renderPlayed() {
  const list = $('played');
  list.replaceChildren();
  const now = Date.now();
  for (const entry of played) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'played-item';
    row.dataset.channelId = entry.channelId;
    const text = document.createElement('span');
    text.className = 'played-text';
    for (const [cls, value] of [
      ['h-title', entry.title],
      ['h-artist', entry.artist],
      ['h-meta', `${entry.channelTitle} · ${relativeTime(entry.playedAt, now)}`],
    ]) {
      const line = document.createElement('div');
      line.className = cls;
      line.textContent = value;
      text.append(line);
    }
    row.append(makeTile(entry.title, entry.artUrl || entry.channelArt), text);
    row.addEventListener('click', () => {
      if (entry.audioUrl) {
        // played without a channel (replayed from the site history): replay just that track
        playTrackDirectly({ title: entry.title, artist: entry.artist, album: '', year: null, duration: 0, audioUrl: entry.audioUrl, secondaryUrl: null, artUrl: entry.artUrl });
      } else {
        playChannel({ id: entry.channelId, andoid: entry.andoid, title: entry.channelTitle, art: entry.channelArt });
      }
    });
    list.append(row);
  }
  $('played-empty').hidden = played.length > 0;
  $('clear-played').hidden = played.length === 0;
}

function selectTab(name, { focus = false, save = true } = {}) {
  for (const tab of TABS) {
    const selected = tab === name;
    const button = $(`tab-${tab}`);
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
    $(`${tab}-panel`).hidden = !selected;
    if (selected && focus) button.focus();
  }
  if (name === 'played') renderPlayed();
  if (name === 'history') loadSiteHistory();
  if (save) chrome.storage.local.set({ activeTab: name }).catch(() => {});
}

function currentTab() {
  return TABS.find((tab) => $(`tab-${tab}`).getAttribute('aria-selected') === 'true') || 'favorites';
}

$('tab-favorites').addEventListener('click', () => selectTab('favorites'));
$('tab-history').addEventListener('click', () => selectTab('history'));
$('tab-played').addEventListener('click', () => selectTab('played'));
document.querySelector('[role=tablist]').addEventListener('keydown', (event) => {
  const index = TABS.indexOf(currentTab());
  const target = {
    ArrowRight: (index + 1) % TABS.length,
    ArrowLeft: (index + TABS.length - 1) % TABS.length,
    Home: 0,
    End: TABS.length - 1,
  }[event.key];
  if (target === undefined) return;
  event.preventDefault();
  selectTab(TABS[target], { focus: true });
});

// Cleared through the service worker so it is ordered with pending played-song writes.
$('clear-played').addEventListener('click', () => command({ type: 'clearPlayed' }));

async function loadLocalState() {
  let stored = {};
  try {
    stored = await chrome.storage.local.get(['playedSongs', 'activeTab']);
  } catch {
    // storage unavailable: fall back to defaults
  }
  played = Array.isArray(stored.playedSongs) ? stored.playedSongs : [];
  selectTab(TABS.includes(stored.activeTab) ? stored.activeTab : 'favorites', { save: false });
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.playedSongs) return;
  played = Array.isArray(changes.playedSongs.newValue) ? changes.playedSongs.newValue : [];
  renderPlayed();
});
setInterval(() => { if (currentTab() === 'played') renderPlayed(); }, 30000);

async function loadAccount() {
  const mine = ++loadId;
  apiError = null;
  $('state-logged-out').hidden = true;
  $('favorites-section').hidden = true;
  setStatus(null);
  if (!navigator.onLine) {
    apiError = OFFLINE_MESSAGE;
    renderError();
    return;
  }
  try {
    const { loggedIn } = await client.getUserStatus();
    if (mine !== loadId) return;
    setStatus(loggedIn);
    if (!loggedIn) {
      $('state-logged-out').hidden = false;
    } else {
      const channels = await client.getFavorites();
      if (mine !== loadId) return;
      renderFavorites(channels);
    }
  } catch (err) {
    if (mine !== loadId) return;
    apiError = err instanceof AccuRadio.ApiError ? UNAVAILABLE_MESSAGE : OFFLINE_MESSAGE;
  }
  renderError();
}

let opening = false;

async function openLogin() {
  if (opening) return;
  opening = true;
  try {
    await focusOrCreateLoginTab();
  } finally {
    opening = false;
  }
}

async function focusOrCreateLoginTab() {
  const [existing] = await chrome.tabs.query({ url: 'https://www.accuradio.com/log-in*' });
  if (existing) {
    await chrome.tabs.update(existing.id, { active: true });
    await chrome.windows.update(existing.windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url: LOGIN_URL });
  }
}

$('open-login').addEventListener('click', openLogin);
$('btn-playpause').addEventListener('click', () =>
  command({ type: playerState.status === 'paused' ? 'resume' : 'pause' }));
$('btn-next').addEventListener('click', () => command({ type: 'next' }));
$('btn-mute').addEventListener('click', () => command({ type: 'mute', muted: !playerState.muted }));

const slider = $('volume');
slider.addEventListener('pointerdown', () => { sliding = true; });
const endSlide = () => { sliding = false; renderVolume(); };
slider.addEventListener('pointerup', endSlide);
slider.addEventListener('pointercancel', endSlide);
slider.addEventListener('blur', endSlide);
slider.addEventListener('input', () => {
  slider.style.setProperty('--fill', `${slider.value}%`);
  command({ type: 'volume', value: Number(slider.value) / 100 });
});

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (!Messages.isTrustedSender(sender, chrome.runtime.id)) return;
  if (msg && msg.type === 'state') setPlayerState(msg.state);
});
window.addEventListener('online', loadAccount);
window.addEventListener('offline', () => {
  ++loadId;
  apiError = OFFLINE_MESSAGE;
  renderError();
});

loadLocalState();
command({ type: 'getState' });
loadAccount();
