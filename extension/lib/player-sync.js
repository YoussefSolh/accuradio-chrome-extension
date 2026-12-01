(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PlayerSync = api;
})(typeof self !== 'undefined' ? self : this, function () {
  function nextStateOnMediaEvent(status, event, { current, paused, ended, ownPause }) {
    if (!current || ended) return status;
    if (event === 'pause' && paused && !ownPause && (status === 'playing' || status === 'loading')) {
      return 'paused';
    }
    if (event === 'play' && !paused && status === 'paused') return 'playing';
    return status;
  }

  return { nextStateOnMediaEvent };
});
