// Stateless router. Player state lives in the offscreen document so it survives service worker
// restarts; this worker only creates that document and forwards commands to it.
importScripts('lib/messages.js');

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
    msg = { ...msg, value: Math.min(1, Math.max(0, msg.value)) };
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

// A failure to create or reach the offscreen document must surface in the popup, not look like idle.
function unavailableState() {
  return {
    ...IDLE_STATE,
    status: 'error',
    error: { code: 'unavailable', message: 'Could not start the player. Try again, or reload the extension.' },
  };
}

// Commands are handled strictly one at a time, in arrival order: otherwise a second play could overtake
// the first while the offscreen document is being created, and pause/next could be dropped meanwhile.
let commandQueue = Promise.resolve();

function enqueueCommand(msg) {
  const result = commandQueue.then(() => handle(msg)).catch(unavailableState);
  commandQueue = result;
  return result;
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

function clearHistory() {
  historyQueue = historyQueue.then(() => chrome.storage.local.set({ history: [] })).catch(() => {});
  return historyQueue;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target || !Messages.isTrustedSender(sender, chrome.runtime.id)) return;
  if (msg.type === 'record' || msg.type === 'clearHistory') {
    const write = msg.type === 'clearHistory' ? clearHistory() : Messages.validateMessage(msg) ? record(msg.entry) : Promise.resolve();
    write.then(() => sendResponse());
    return true;
  }
  if (!COMMANDS.includes(msg.type)) return;
  // A malformed payload is not executed; the sender just gets the current state back.
  enqueueCommand(Messages.validateMessage(msg) ? msg : { type: 'getState' }).then(sendResponse);
  return true;
});
