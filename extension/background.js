// Stateless router. Player state lives in the offscreen document so it survives service worker
// restarts; this worker only creates that document and forwards commands to it.
importScripts('lib/accuradio.js', 'lib/messages.js', 'lib/cache.js');

// Matches the AccuRadio site: volume starts at 70% (range 0-100%).
const DEFAULT_VOLUME = 0.7;
const IDLE_STATE = { status: 'idle', channel: null, track: null, error: null, volume: DEFAULT_VOLUME, muted: false };
const COMMANDS = ['getState', 'play', 'pause', 'resume', 'stop', 'next', 'volume', 'mute', 'playTrack'];
const PLAYED_LIMIT = 50;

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
  return typeof volume === 'number' ? Math.min(1, Math.max(0, volume)) : DEFAULT_VOLUME;
}

// The mute flag is persisted like the volume, so it also applies while no player exists.
async function storedMuted() {
  const { muted } = await chrome.storage.local.get('muted');
  return muted === true;
}

async function handle(msg) {
  if (msg.type === 'volume') {
    msg = { ...msg, value: Math.min(1, Math.max(0, msg.value)) };
    await chrome.storage.local.set({ volume: msg.value, ...(msg.value > 0 ? { muted: false } : {}) });
  } else if (msg.type === 'mute') {
    await chrome.storage.local.set({ muted: msg.muted });
  }
  if (msg.type === 'play' || msg.type === 'playTrack') {
    await ensureOffscreen();
    const state = await chrome.runtime.sendMessage({ ...msg, volume: await storedVolume(), muted: await storedMuted(), target: 'offscreen' });
    // The site's channel history changes once something plays, so its saved copy must be revalidated.
    if (state && state.status !== 'error') await ChannelCache.markStale(chrome.storage.local, 'history').catch(() => {});
    return state;
  }
  // No player: volume and mute only live in storage and are applied on the next play (no offscreen document is created).
  if (!(await hasOffscreen())) return { ...IDLE_STATE, volume: await storedVolume(), muted: await storedMuted() };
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

// Played songs are written here (not by the popup, which may be closed, and not by the offscreen
// document, which has no chrome.storage). Writes are serialized so rapid records cannot interleave.
// The list used to live under the 'history' key; move it once to 'playedSongs' (never over existing data).
async function migrateLegacyHistory() {
  const { history, playedSongs } = await chrome.storage.local.get(['history', 'playedSongs']);
  if (history === undefined) return;
  if (playedSongs === undefined && Array.isArray(history)) await chrome.storage.local.set({ playedSongs: history });
  await chrome.storage.local.remove('history');
}

let playedQueue = migrateLegacyHistory().catch(() => {});

function record(entry) {
  playedQueue = playedQueue.then(async () => {
    const { playedSongs: played = [] } = await chrome.storage.local.get('playedSongs');
    const last = played[0];
    if (last && last.channelId === entry.channelId && last.title === entry.title && last.artist === entry.artist) return;
    await chrome.storage.local.set({ playedSongs: [entry, ...played].slice(0, PLAYED_LIMIT) });
  }).catch(() => {});
  return playedQueue;
}

function clearPlayed() {
  playedQueue = playedQueue.then(() => chrome.storage.local.set({ playedSongs: [] })).catch(() => {});
  return playedQueue;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target || !Messages.isTrustedSender(sender, chrome.runtime.id)) return;
  if (msg.type === 'record' || msg.type === 'clearPlayed') {
    const write = msg.type === 'clearPlayed' ? clearPlayed() : Messages.validateMessage(msg) ? record(msg.entry) : Promise.resolve();
    write.then(() => sendResponse());
    return true;
  }
  if (!COMMANDS.includes(msg.type)) return;
  // A malformed payload is not executed; the sender just gets the current state back.
  enqueueCommand(Messages.validateMessage(msg) ? msg : { type: 'getState' }).then(sendResponse);
  return true;
});
