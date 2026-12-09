// Message trust + payload validation shared by the service worker, offscreen document and popup.
// Classic script + CommonJS, like accuradio.js, so it also runs under `node --test`.
(function (root, factory) {
  const accuradio = typeof module !== 'undefined' && module.exports ? require('./accuradio.js') : root.AccuRadio;
  const api = factory(accuradio);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Messages = api;
})(typeof self !== 'undefined' ? self : this, function (AccuRadio) {
  const str = (v) => typeof v === 'string';
  const nonEmpty = (v) => str(v) && v.length > 0;
  const num = (v) => typeof v === 'number' && Number.isFinite(v);
  const httpsOrNull = (v) => v === null || v === undefined || (str(v) && v.startsWith('https://'));

  function isTrustedSender(sender, runtimeId) {
    return !!sender && !!runtimeId && sender.id === runtimeId;
  }

  function validChannel(c) {
    return !!c && typeof c === 'object' && nonEmpty(c.id) && (num(c.andoid) || nonEmpty(c.andoid)) &&
      str(c.title) && httpsOrNull(c.art);
  }

  const optionalNum = (v) => v === null || v === undefined || num(v);
  const optionalTrusted = (v) => v === null || v === undefined || AccuRadio.isTrustedUrl(v);

  // A track played directly or restored from storage.
  function validTrack(t) {
    return !!t && typeof t === 'object' && str(t.title) && str(t.artist) && AccuRadio.isTrustedUrl(t.audioUrl) &&
      (t.album === undefined || str(t.album)) && optionalNum(t.year) && optionalNum(t.duration) &&
      optionalTrusted(t.secondaryUrl) && httpsOrNull(t.artUrl);
  }

  function validEntry(e) {
    return !!e && typeof e === 'object' && nonEmpty(e.channelId) && (num(e.andoid) || nonEmpty(e.andoid)) &&
      str(e.channelTitle) && str(e.title) && str(e.artist) && num(e.playedAt) &&
      httpsOrNull(e.channelArt) && httpsOrNull(e.artUrl) && optionalTrusted(e.audioUrl);
  }

  // True when msg is a known command with a well-formed payload.
  function validateMessage(msg) {
    if (!msg || typeof msg !== 'object') return false;
    switch (msg.type) {
      case 'getState': case 'pause': case 'resume': case 'stop': case 'next': case 'clearPlayed': return true;
      case 'play': return validChannel(msg.channel);
      case 'playTrack': return validTrack(msg.track);
      case 'restore': return (msg.channel === null || validChannel(msg.channel)) && validTrack(msg.track) &&
        num(msg.volume) && msg.volume >= 0 && msg.volume <= 1 && typeof msg.muted === 'boolean';
      case 'volume': return num(msg.value);
      case 'mute': return typeof msg.muted === 'boolean';
      case 'record': return validEntry(msg.entry);
      default: return false;
    }
  }

  return { isTrustedSender, validateMessage };
});
