// Offscreen document: owns the <audio> element and live playback state.
// Commands arrive as { target: 'offscreen', type }; every change is broadcast as { type: 'state', state }.
const client = AccuRadio.createClient((url, init) => fetch(url, init));

const MAX_TRACK_FAILURES = 3;

const audio = new Audio(); // no crossOrigin: the CDN files carry no CORS headers
audio.volume = 0.7; // site default; the persisted level overrides it on every play
let state = { status: 'idle', channel: null, track: null, error: null, volume: audio.volume, muted: audio.muted };
let recordedTrack = null; // the track already sent to the played songs, so pause/resume does not re-record it
let queue = [];
let generation = 0; // bumped on every play/next so stale async results are ignored
let failures = 0;
let holding = false; // the user paused: nothing may start playing until they resume
let secondaryTried = false; // the current track already fell back to its secondary CDN
const mediaSession = navigator.mediaSession;
let metadataTrack = null;

function clearAudio() {
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
}

// Media events are queued asynchronously, so one can arrive after the state moved on (pause, a new
// channel, Next). Only act on events from the source that belongs to the current track.
function sourceIsCurrent() {
  const src = audio.getAttribute('src');
  const track = state.track;
  return !!src && !!track && (src === track.audioUrl || src === track.secondaryUrl);
}

// `rev` orders snapshots: a command response can reach the popup after a newer broadcast, and the
// popup drops anything older than what it already shows. Seeded from the clock so a recreated
// offscreen document continues above the previous one.
let rev = Date.now();

function setState(patch) {
  state = { ...state, ...patch, rev: ++rev };
  updateMediaSession();
  chrome.runtime.sendMessage({ type: 'state', state }).catch(() => {});
}

function updateMediaSession() {
  if (!mediaSession) return;
  const { status, track, channel } = state;
  if (track !== metadataTrack) {
    metadataTrack = track;
    mediaSession.metadata = track ? new MediaMetadata({
      title: track.title,
      artist: track.artist,
      album: channel ? `AccuRadio · ${channel.title}` : 'AccuRadio',
      artwork: track.artUrl ? [{ src: track.artUrl }] : [],
    }) : null;
  }
  mediaSession.playbackState = status === 'playing' || status === 'paused' ? status : 'none';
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
  secondaryTried = false;
  setState({ status: holding ? 'paused' : 'loading', track, error: null });
  audio.src = track.audioUrl;
  if (!holding) startPlayback(mine);
}

function startPlayback(mine) {
  audio.play().catch((err) => {
    if (mine !== generation) return;
    if (err && err.name === 'NotAllowedError') {
      fail({ code: 'blocked', message: 'The browser blocked audio playback.' });
    }
    // Other rejections (unsupported source, aborted load) are handled by the 'error' event.
  });
}

function start(channel) {
  holding = false;
  generation++;
  clearAudio();
  queue = [];
  failures = 0;
  setState({ status: 'loading', channel, track: null, error: null });
  return playNext();
}

// Plays one track with no channel (e.g. replayed from the site history); when it ends the player goes idle.
function startTrack(raw) {
  const track = {
    title: raw.title,
    artist: raw.artist,
    album: raw.album || '',
    year: typeof raw.year === 'number' ? raw.year : null,
    duration: typeof raw.duration === 'number' ? raw.duration : 0,
    audioUrl: raw.audioUrl,
    secondaryUrl: raw.secondaryUrl || null,
    artUrl: raw.artUrl || null,
  };
  holding = false;
  generation++;
  clearAudio();
  queue = [];
  failures = 0;
  secondaryTried = false;
  setState({ status: 'loading', channel: null, track, error: null });
  audio.src = track.audioUrl;
  startPlayback(generation);
}

function skip() {
  if (!state.channel || state.status === 'idle') return;
  holding = false;
  generation++;
  clearAudio();
  setState({ status: 'loading', track: null });
  return playNext();
}

function recordPlayed() {
  const { channel, track } = state;
  if (!track || recordedTrack === track) return;
  recordedTrack = track;
  // A track played without a channel (replayed from the site history) is recorded under the channel id
  // 'history' with its audioUrl, so the Played songs list can replay it directly.
  chrome.runtime.sendMessage({
    type: 'record',
    entry: {
      channelId: channel ? channel.id : 'history',
      andoid: channel ? channel.andoid : 0,
      channelTitle: channel ? channel.title : 'From your history',
      channelArt: channel ? channel.art : null,
      title: track.title,
      artist: track.artist,
      artUrl: track.artUrl,
      ...(channel ? {} : { audioUrl: track.audioUrl }),
      playedAt: Date.now(),
    },
  }).catch(() => {});
}

function setVolume(value, unmute = true) {
  audio.volume = Math.min(1, Math.max(0, Number(value) || 0));
  if (unmute && audio.volume > 0 && audio.muted) audio.muted = false;
  setState({ volume: audio.volume, muted: audio.muted });
}

function pause() {
  // A resume that is still buffering reports 'paused' with holding cleared: a pause then has to take effect too.
  const resuming = state.status === 'paused' && !holding;
  if (state.status !== 'playing' && state.status !== 'loading' && !resuming) return;
  holding = true;
  audio.pause();
  setState({ status: 'paused' });
}

function resume() {
  if (state.status !== 'paused') return;
  holding = false;
  if (sourceIsCurrent()) audio.play().catch(() => {});
  else setState({ status: 'loading' }); // a pending playlist starts playing when it arrives
}

function stop() {
  generation++;
  holding = false;
  queue = [];
  recordedTrack = null;
  failures = 0;
  secondaryTried = false;
  clearAudio();
  setState({ status: 'idle', channel: null, track: null, error: null });
}

function restore({ channel, track, volume, muted }) {
  generation++;
  holding = true;
  queue = [];
  recordedTrack = track;
  failures = 0;
  secondaryTried = false;
  clearAudio();
  audio.volume = volume;
  audio.muted = muted;
  setState({ status: 'paused', channel, track, error: null, volume, muted });
  audio.src = track.audioUrl;
}

// An OS "stop" (e.g. Bluetooth earbuds removed) only pauses, so the channel and song stay in the player.
const mediaActions = { play: resume, pause, stop: pause, nexttrack: skip };
if (mediaSession) {
  for (const [action, handler] of Object.entries(mediaActions)) {
    mediaSession.setActionHandler(action, handler);
  }
}

for (const event of ['pause', 'play']) {
  audio.addEventListener(event, () => {
    if (event === 'play' && !holding) return; // requested playback still waits for 'playing'
    const status = PlayerSync.nextStateOnMediaEvent(state.status, event, {
      current: sourceIsCurrent(), paused: audio.paused, ended: audio.ended, ownPause: holding,
    });
    if (status === state.status) return;
    holding = status === 'paused';
    setState({ status });
  });
}

audio.addEventListener('playing', () => {
  if (holding || audio.paused || !sourceIsCurrent()) return;
  failures = 0;
  setState({ status: 'playing', error: null });
  recordPlayed();
});

audio.addEventListener('ended', () => {
  if (holding || !sourceIsCurrent()) return;
  generation++;
  clearAudio();
  if (!state.channel) {
    setState({ status: 'idle', track: null, error: null });
    return;
  }
  if (!queue.length) setState({ status: 'loading', track: null });
  playNext();
});

audio.addEventListener('error', () => {
  if (state.status === 'idle' || state.status === 'error' || !sourceIsCurrent()) return;
  const track = state.track;
  if (!secondaryTried && track.secondaryUrl && audio.getAttribute('src') === track.audioUrl) {
    secondaryTried = true;
    audio.src = track.secondaryUrl;
    if (!holding) startPlayback(generation);
    return;
  }
  if (!state.channel || ++failures >= MAX_TRACK_FAILURES) {
    fail({ code: 'playback', message: state.channel ? 'This channel could not be played. Try again later.' : 'This song could not be played. Try again later.' });
  } else {
    generation++;
    clearAudio();
    playNext();
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target !== 'offscreen' || !Messages.isTrustedSender(sender, chrome.runtime.id)) return;
  if (!Messages.validateMessage(msg)) {
    sendResponse(state);
    return;
  }
  switch (msg.type) {
    case 'restore':
      if (sender.url === chrome.runtime.getURL('background.js')) restore(msg);
      break;
    case 'play':
      if (typeof msg.muted === 'boolean') audio.muted = msg.muted;
      if (typeof msg.volume === 'number') setVolume(msg.volume, false);
      start(msg.channel);
      break;
    case 'playTrack':
      if (typeof msg.muted === 'boolean') audio.muted = msg.muted;
      if (typeof msg.volume === 'number') setVolume(msg.volume, false);
      startTrack(msg.track);
      break;
    case 'next':
      skip();
      break;
    case 'pause':
      pause();
      break;
    case 'resume':
      resume();
      break;
    case 'stop':
      stop();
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
