// Stateless router. Player state lives in the offscreen document so it survives service worker
// restarts; this worker only creates that document and forwards commands to it.
const IDLE_STATE = { status: 'idle', channel: null, track: null, error: null };
const COMMANDS = ['getState', 'play', 'pause', 'resume', 'next'];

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

async function handle(msg) {
  if (msg.type === 'play') await ensureOffscreen();
  else if (!(await hasOffscreen())) return IDLE_STATE;
  return chrome.runtime.sendMessage({ ...msg, target: 'offscreen' });
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target || !COMMANDS.includes(msg.type)) return;
  handle(msg).then(sendResponse, () => sendResponse(IDLE_STATE));
  return true;
});
