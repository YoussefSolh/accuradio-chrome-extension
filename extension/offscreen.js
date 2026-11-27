// Offscreen document: owns the <audio> element and the playback state. The service worker is
// stateless and may be killed at any time; this document is the source of truth.
// Commands arrive as { target: 'offscreen', type }; every change is broadcast as { type: 'state', state }.
const client = AccuRadio.createClient((url, init) => fetch(url, init));

const MAX_TRACK_FAILURES = 3;

const audio = new Audio(); // no crossOrigin: the CDN files carry no CORS headers
let state = { status: 'idle', channel: null, track: null, error: null, volume: audio.volume, muted: audio.muted };
let recordedTrack = null; // the track already sent to the history, so pause/resume does not re-record it
let queue = [];
let generation = 0; // bumped on every play/next so stale async results are ignored
let failures = 0;

function setState(patch) {
  state = { ...state, ...patch };
  chrome.runtime.sendMessage({ type: 'state', state }).catch(() => {});
}

function describeError(err) {
  if (err instanceof AccuRadio.DailyLimitError) {
    return { code: 'daily_limit', message: 'Daily listening limit reached. Try again tomorrow.' };
  }
  if (err && err.code) return err;
  if (err instanceof AccuRadio.ApiError) {
    return { code: 'playlist', message: 'AccuRadio could not load this channel. Try again later.' };
  }
  return { code: 'network', message: 'Could not reach AccuRadio. Check your connection and try again.' };
}

function fail(err) {
  audio.pause();
  queue = [];
  setState({ status: 'error', track: null, error: describeError(err) });
}

async function playNext() {
  const mine = generation;
  if (!queue.length) {
    try {
      const tracks = await client.getPlaylist(state.channel);
      if (mine !== generation) return;
      if (!tracks.length) {
        throw { code: 'empty', message: 'AccuRadio returned no playable songs for this channel.' };
      }
      queue = tracks;
    } catch (err) {
      if (mine === generation) fail(err);
      return;
    }
  }
  const track = queue.shift();
  setState({ status: 'loading', track, error: null });
  audio.src = track.audioUrl;
  audio.play().catch((err) => {
    if (mine !== generation) return;
    if (err && err.name === 'NotAllowedError') {
      fail({ code: 'blocked', message: 'The browser blocked audio playback.' });
    }
    // Other rejections (unsupported source, aborted load) are handled by the 'error' event.
  });
}

function start(channel) {
  generation++;
  audio.pause();
  queue = [];
  failures = 0;
  setState({ status: 'loading', channel, track: null, error: null });
  return playNext();
}

function skip() {
  if (!state.channel || state.status === 'idle') return;
  generation++;
  audio.pause();
  return playNext();
}

function recordHistory() {
  const { channel, track } = state;
  if (!channel || !track || recordedTrack === track) return;
  recordedTrack = track;
  chrome.runtime.sendMessage({
    type: 'record',
    entry: {
      channelId: channel.id,
      andoid: channel.andoid,
      channelTitle: channel.title,
      channelArt: channel.art,
      title: track.title,
      artist: track.artist,
      artUrl: track.artUrl,
      playedAt: Date.now(),
    },
  }).catch(() => {});
}

function setVolume(value, unmute = true) {
  audio.volume = Math.min(1, Math.max(0, Number(value) || 0));
  if (unmute && audio.volume > 0 && audio.muted) audio.muted = false;
  setState({ volume: audio.volume, muted: audio.muted });
}

audio.addEventListener('playing', () => {
  failures = 0;
  setState({ status: 'playing', error: null });
  recordHistory();
});

audio.addEventListener('ended', () => {
  generation++;
  playNext();
});

audio.addEventListener('error', () => {
  if (state.status === 'idle' || state.status === 'error' || !state.track) return;
  if (++failures >= MAX_TRACK_FAILURES) {
    fail({ code: 'playback', message: 'This channel could not be played. Try again later.' });
  } else {
    generation++;
    playNext();
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target !== 'offscreen') return;
  switch (msg.type) {
    case 'play':
      if (typeof msg.volume === 'number') setVolume(msg.volume, false);
      start(msg.channel);
      break;
    case 'next':
      skip();
      break;
    case 'pause':
      if (state.status === 'playing' || state.status === 'loading') {
        audio.pause();
        setState({ status: 'paused' });
      }
      break;
    case 'resume':
      if (state.status === 'paused') audio.play().catch(() => {});
      break;
    case 'volume':
      setVolume(msg.value);
      break;
    case 'mute':
      audio.muted = !!msg.muted;
      setState({ muted: audio.muted });
      break;
    case 'getState':
      break;
  }
  sendResponse(state);
});
