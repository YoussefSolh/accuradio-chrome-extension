// Stateless router. Player state lives in the offscreen document so it survives service worker
// restarts; this worker only creates that document and forwards commands to it.
const IDLE_STATE = { status: 'idle', channel: null, track: null, error: null, volume: 1, muted: false };
const COMMANDS = ['getState', 'play', 'pause', 'resume', 'next', 'volume', 'mute'];
const HISTORY_LIMIT = 50;

let creating = null;

async function hasOffscreen() {
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  return contexts.length > 0;
}

async function ensureOffscreen() {
  if (await hasOffscreen()) return;
  if (!creating) {
    creating = chrome.offscreen.createDocument({
      url: 'offscreen.html',
      reasons: ['AUDIO_PLAYBACK'],
      justification: 'Play AccuRadio audio while the popup is closed',
    }).finally(() => { creating = null; });
  }
  await creating;
}

// The offscreen document has no chrome.storage, so the volume level is persisted here.
async function storedVolume() {
  const { volume } = await chrome.storage.local.get('volume');
  return typeof volume === 'number' ? Math.min(1, Math.max(0, volume)) : 1;
}

async function handle(msg) {
  if (msg.type === 'volume') {
    msg = { ...msg, value: Math.min(1, Math.max(0, Number(msg.value) || 0)) };
    await chrome.storage.local.set({ volume: msg.value });
  }
  if (msg.type === 'play') {
    await ensureOffscreen();
    msg = { ...msg, volume: await storedVolume() };
  } else if (!(await hasOffscreen())) {
    return { ...IDLE_STATE, volume: await storedVolume() };
  }
  return chrome.runtime.sendMessage({ ...msg, target: 'offscreen' });
}

// History is written here (not by the popup, which may be closed, and not by the offscreen
// document, which has no chrome.storage). Writes are serialized so rapid records cannot interleave.
let historyQueue = Promise.resolve();

function record(entry) {
  historyQueue = historyQueue.then(async () => {
    const { history = [] } = await chrome.storage.local.get('history');
    const last = history[0];
    if (last && last.channelId === entry.channelId && last.title === entry.title && last.artist === entry.artist) return;
    await chrome.storage.local.set({ history: [entry, ...history].slice(0, HISTORY_LIMIT) });
  }).catch(() => {});
  return historyQueue;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'record' && !msg.target) {
    record(msg.entry).then(() => sendResponse());
    return true;
  }
  if (!msg || msg.target || !COMMANDS.includes(msg.type)) return;
  handle(msg).then(sendResponse, () => sendResponse(IDLE_STATE));
  return true;
});
