const LOGIN_URL = 'https://www.accuradio.com/log-in';
const OFFLINE_MESSAGE = 'You appear to be offline. Connect to the internet and try again.';
const UNAVAILABLE_MESSAGE = 'AccuRadio did not respond as expected. Try again later.';
const TABS = ['history', 'favorites', 'played'];

const client = AccuRadio.createClient((url, init) => fetch(url, init));
const $ = (id) => document.getElementById(id);

let playerState = { status: 'idle', channel: null, track: null, error: null, volume: 0.7, muted: false };
let favoritesError = null;
let commandError = null;
let accountCheck;
let verifiedAccount;
let provisionalAccountId;
const storage = chrome.storage.local;
const lists = { favorites: {}, history: {} };
let sliding = false;
let played = [];

function renderError() {
  const showFavoritesError = currentTab() === 'favorites' && !$('browse-panel').hidden;
  const message = (playerState.status === 'error' && playerState.error && playerState.error.message)
    || commandError || (showFavoritesError && favoritesError);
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

// A focused button that becomes disabled would drop focus to <body>; hand it to a control that stays enabled.
function setDisabled(button, disabled) {
  if (disabled && document.activeElement === button) {
    const fallback = [$('btn-mute'), $('btn-browse')].find((el) => !el.disabled);
    if (fallback) fallback.focus();
  }
  button.disabled = disabled;
}

function renderPlayer() {
  const { status, channel, track } = playerState;
  const active = status === 'loading' || status === 'playing' || status === 'paused';
  $('np-title').textContent = track ? track.title : (active ? '' : 'Nothing playing');
  $('np-artist').textContent = track ? track.artist : '';
  $('np-channel').textContent = active ? (channel?.title || (track ? 'From your history' : '')) : '';
  const art = $('np-art');
  if (track?.artUrl) art.src = track.artUrl;
  else art.removeAttribute('src');
  art.hidden = !track?.artUrl;
  $('np-spinner').hidden = !(status === 'loading' && !track);
  const canPause = active && status !== 'paused';
  $('btn-playpause').setAttribute('aria-label', canPause ? 'Pause' : 'Play');
  $('btn-playpause').dataset.state = canPause ? 'playing' : 'paused';
  setDisabled($('btn-playpause'), !active);
  setDisabled($('btn-next'), !active || !channel);
  setDisabled($('btn-stop'), !active);
  renderVolume();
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
    const state = await sendWithRetry(msg);
    commandError = null;
    setPlayerState(state);
  } catch {
    commandError = UNAVAILABLE_MESSAGE;
    if (msg.type === 'play') {
      // Roll back the optimistic loading state: nothing is loading if the worker never answered.
      sendWithRetry({ type: 'getState' }).then(setPlayerState, () => {});
    }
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

// ---- History tab: the account's channel history from AccuRadio (read-only) ----
function showHistory(part) {
  $('history-loading').hidden = part !== 'loading';
  $('history-logged-out').hidden = part !== 'loggedOut';
  $('history-error').hidden = part !== 'error';
  $('history-empty').hidden = part !== 'empty';
  if (part !== 'list') $('history-list').replaceChildren();
}

function renderChannelHistory(channels) {
  if (!channels.length) return showHistory('empty');
  showHistory('list');
  renderChannelCards($('history-list'), channels);
  renderPlayer();
}

// Channel cards, shared by Favorites and History: click starts the channel.
function renderChannelCards(list, channels) {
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
}

function renderFavorites(channels) {
  renderChannelCards($('favorites'), channels);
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

function formatPlayedAt(playedAt) {
  return new Date(playedAt).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' });
}

function renderPlayed() {
  const list = $('played');
  list.replaceChildren();
  const now = Date.now();
  for (const entry of played) {
    const row = document.createElement('li');
    row.className = 'played-item';
    row.title = formatPlayedAt(entry.playedAt);
    const text = document.createElement('div');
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
    list.append(row);
  }
  $('played-empty').hidden = played.length > 0;
  $('clear-played').hidden = played.length === 0;
}

function selectTab(name, { focus = false, save = true } = {}) {
  const switched = name !== currentTab();
  for (const tab of TABS) {
    const selected = tab === name;
    const button = $(`tab-${tab}`);
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
    $(`${tab}-panel`).hidden = !selected;
    if (selected && focus) button.focus();
  }
  if (name === 'played') renderPlayed();
  if (switched && name === 'history' && !$('browse-panel').hidden) loadHistory();
  renderCacheNote();
  renderError();
  if (save) chrome.storage.local.set({ activeTab: name }).catch(() => {});
}

function currentTab() {
  return TABS.find((tab) => $(`tab-${tab}`).getAttribute('aria-selected') === 'true') || TABS[0];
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
  selectTab(TABS.includes(stored.activeTab) ? stored.activeTab : TABS[0], { save: false });
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.playedSongs) return;
  played = Array.isArray(changes.playedSongs.newValue) ? changes.playedSongs.newValue : [];
  renderPlayed();
});
setInterval(() => { if (currentTab() === 'played') renderPlayed(); }, 30000);

function renderCacheNote() {
  $('cache-note').hidden = !lists[currentTab()]?.saved;
}

function listError(err) {
  return err instanceof AccuRadio.ApiError ? UNAVAILABLE_MESSAGE : OFFLINE_MESSAGE;
}

function renderList(name, channels) {
  const list = lists[name];
  const signature = JSON.stringify(channels);
  if (signature === list.signature) return;
  list.signature = signature;
  if (name === 'history') renderChannelHistory(channels);
  else renderFavorites(channels);
}

async function refreshList(name, account) {
  const list = lists[name];
  const current = () => accountCheck === account.check;
  const { accountId, error } = account;
  const saved = await ChannelCache.read(storage, name, accountId).catch(() => null);
  if (!current()) return;
  list.saved = false;
  if (name === 'favorites') {
    favoritesError = null;
    $('favorites-loading').hidden = Boolean(saved || error);
  }
  if (saved) renderList(name, saved.channels);
  else {
    list.signature = undefined;
    if (name === 'history') showHistory('loading');
    else $('favorites-section').hidden = true;
  }
  renderCacheNote();
  renderError();
  if (!error && ChannelCache.isFresh(saved, Date.now())) return;

  try {
    if (error) throw error;
    const channels = await (name === 'history' ? client.getChannelHistory() : client.getFavorites());
    if (!current()) return;
    if (name === 'favorites') $('favorites-loading').hidden = true;
    renderList(name, channels);
    if (accountId) {
      const entry = ChannelCache.makeEntry(channels, accountId, Date.now());
      await ChannelCache.write(storage, name, entry).catch(() => {});
    }
  } catch (err) {
    if (!current()) return;
    if (saved && !ChannelCache.isExpired(saved, Date.now())) {
      list.saved = true;
    } else {
      list.signature = undefined;
      if (name === 'history') {
        $('history-error').textContent = listError(err);
        showHistory('error');
      } else {
        $('favorites-loading').hidden = true;
        $('favorites-section').hidden = true;
        favoritesError = listError(err);
      }
    }
    renderCacheNote();
    renderError();
  }
}

async function checkAccount() {
  try {
    if (!navigator.onLine) throw new TypeError('offline');
    const account = await client.getUserStatus();
    await ChannelCache.reconcile(storage, account.accountId).catch(() => {});
    await ChannelCache.rememberAccount(storage, account.accountId).catch(() => {});
    return account;
  } catch (error) {
    // The saved lists of the last verified account may be READ (never written) while the status is unknown.
    const accountId = verifiedAccount?.accountId ?? await ChannelCache.lastAccount(storage).catch(() => null);
    return { ...verifiedAccount, accountId, error };
  }
}

async function loadAccount() {
  const opening = !accountCheck;
  const check = accountCheck = (async () => {
    if (opening) {
      const accountId = await ChannelCache.lastAccount(storage).catch(() => null);
      const savedLists = await Promise.all(
        Object.keys(lists).map(async (name) => [name, await ChannelCache.read(storage, name, accountId).catch(() => null)])
      );
      if (check !== accountCheck) return;
      provisionalAccountId = accountId;
      for (const [name, saved] of savedLists) {
        if (saved) renderList(name, saved.channels);
      }
      if (lists.favorites.signature === undefined) $('favorites-loading').hidden = false;
      if (lists.history.signature === undefined) showHistory('loading');
    }
    return checkAccount();
  })();
  const account = await check;
  if (check !== accountCheck) return;
  if (!account.error) {
    if (!account.accountId || account.accountId !== (verifiedAccount?.accountId ?? provisionalAccountId)) {
      for (const list of Object.values(lists)) {
        list.signature = undefined;
        list.saved = false;
      }
      $('favorites').replaceChildren();
      $('favorites-section').hidden = true;
      showHistory(account.loggedIn ? 'loading' : 'loggedOut');
    }
    provisionalAccountId = null;
    verifiedAccount = account;
    setStatus(account.loggedIn);
    $('state-logged-out').hidden = account.loggedIn;
    if (!account.loggedIn) $('favorites-loading').hidden = true;
    favoritesError = null;
    renderCacheNote();
    renderError();
  }
  if (account.loggedIn || account.error) refreshList('favorites', { ...account, check });
  if (currentTab() === 'history' && !$('browse-panel').hidden) loadHistory();
}

async function loadHistory() {
  const check = accountCheck;
  const account = await check;
  if (check !== accountCheck || currentTab() !== 'history' || $('browse-panel').hidden) return;
  if (!account.loggedIn && !account.error) return showHistory('loggedOut');
  const list = lists.history;
  if (list.pending === check) return;
  list.pending = check;
  try {
    await refreshList('history', { ...account, check });
  } finally {
    if (list.pending === check) list.pending = null;
  }
}

$('btn-browse').addEventListener('click', () => {
  const panel = $('browse-panel');
  const open = panel.hidden;
  panel.hidden = !open;
  $('btn-browse').setAttribute('aria-expanded', String(open));
  renderError();
  if (open && currentTab() === 'history') loadHistory();
});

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
$('btn-stop').addEventListener('click', () => command({ type: 'stop' }));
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
window.addEventListener('offline', loadAccount);

loadLocalState();
command({ type: 'getState' });
loadAccount();
