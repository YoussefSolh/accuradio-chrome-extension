const LOGIN_URL = 'https://www.accuradio.com/log-in';
const OFFLINE_MESSAGE = 'You appear to be offline. Connect to the internet and try again.';
const UNAVAILABLE_MESSAGE = 'AccuRadio did not respond as expected. Try again later.';

const client = AccuRadio.createClient((url, init) => fetch(url, init));
const $ = (id) => document.getElementById(id);

let playerState = { status: 'idle', channel: null, track: null, error: null };
let apiError = null;
let loadId = 0;

function renderError() {
  const message = (playerState.status === 'error' && playerState.error && playerState.error.message) || apiError;
  $('error-message').textContent = message || '';
  $('error-message').hidden = !message;
}

function renderPlayer() {
  const { status, channel, track } = playerState;
  const active = status === 'loading' || status === 'playing' || status === 'paused';
  $('now-playing').hidden = !active;
  if (active) {
    $('np-title').textContent = track ? track.title : 'Loading...';
    $('np-artist').textContent = track ? track.artist : '';
    $('np-channel').textContent = channel ? channel.title : '';
    const art = $('np-art');
    if (track && track.artUrl) art.src = track.artUrl;
    else art.removeAttribute('src');
    art.hidden = !(track && track.artUrl);
    $('btn-playpause').textContent = status === 'paused' ? 'Play' : 'Pause';
  }
  for (const button of document.querySelectorAll('button.channel')) {
    button.classList.toggle('current', active && !!channel && button.dataset.channelId === channel.id);
  }
  renderError();
}

function setPlayerState(state) {
  if (state && state.status) playerState = state;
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

function makeTile(channel) {
  const tile = document.createElement('span');
  tile.className = 'tile';
  tile.style.setProperty('--hue', tileHue(channel.title));
  tile.dataset.initial = (String(channel.title).trim()[0] || '?').toUpperCase();
  if (channel.art) {
    const img = document.createElement('img');
    img.alt = '';
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', () => img.remove());
    img.src = channel.art;
    tile.append(img);
  }
  return tile;
}

function renderFavorites(channels) {
  const list = $('favorites');
  list.replaceChildren();
  for (const channel of channels) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'channel';
    button.dataset.channelId = channel.id;
    const label = document.createElement('span');
    label.textContent = channel.title;
    button.append(makeTile(channel), label);
    button.addEventListener('click', () => {
      setPlayerState({ status: 'loading', channel, track: null, error: null });
      command({ type: 'play', channel });
    });
    list.append(button);
  }
  $('favorites-empty').hidden = channels.length > 0;
  $('favorites-section').hidden = false;
}

async function loadAccount() {
  const mine = ++loadId;
  apiError = null;
  $('state-logged-out').hidden = true;
  $('favorites-section').hidden = true;
  if (!navigator.onLine) {
    apiError = OFFLINE_MESSAGE;
    renderError();
    return;
  }
  try {
    const { loggedIn } = await client.getUserStatus();
    if (mine !== loadId) return;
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

chrome.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === 'state') setPlayerState(msg.state);
});
window.addEventListener('online', loadAccount);
window.addEventListener('offline', () => {
  ++loadId;
  apiError = OFFLINE_MESSAGE;
  renderError();
});

command({ type: 'getState' });
loadAccount();
