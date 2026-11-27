// AccuRadio API client. Classic script + CommonJS so it loads in extension pages
// (<script>, importScripts) and under `node --test`. See docs/superpowers/specs/recon-accuradio-api.md.
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.AccuRadio = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const BASE = 'https://www.accuradio.com';
  const DEFAULT_CDN = 'https://d1qg6pckcqcdk0.cloudfront.net/';
  const COVERS = 'https://cdn.accuradio.com/static/images/covers300';
  const TILES = 'https://images.accuradio.com/tiles/default/';

  class ApiError extends Error {
    constructor(message, reason) {
      super(message);
      this.name = 'ApiError';
      this.reason = reason;
    }
  }

  class DailyLimitError extends ApiError {
    constructor() {
      super('Daily listening limit reached', 'exceeded_daily_limits');
      this.name = 'DailyLimitError';
    }
  }

  function isAd(track) {
    return !!track && (
      track.track_artist === 'runspot' ||
      !!track.ad_source ||
      /blank\.xml$/.test(String(track.fn || ''))
    );
  }

  function trackAudioUrl(track) {
    return `${track.primary || DEFAULT_CDN}${track.fn}.m4a`;
  }

  function trackArtUrl(track) {
    const cover = track && track.album && track.album.cdcover;
    if (!cover) return null;
    const path = String(cover).toLowerCase();
    return COVERS + (path.startsWith('/') ? path : `/${path}`);
  }

  function mapChannel(c) {
    const tile = c.oldid || c.uoldid;
    return { id: c._id.$oid, andoid: c.andoid, title: c.name, art: tile ? `${TILES}${tile}.jpg` : null };
  }

  function mapTrack(t) {
    return {
      title: t.title,
      artist: t.track_artist,
      album: (t.album && t.album.title) || '',
      duration: t.duration,
      audioUrl: trackAudioUrl(t),
      artUrl: trackArtUrl(t),
    };
  }

  function createClient(fetchFn) {
    async function getJson(path) {
      const res = await fetchFn(`${BASE}${path}`, { credentials: 'include' });
      if (!res.ok) throw new ApiError(`HTTP ${res.status} for ${path}`, 'http');
      const text = await res.text();
      try {
        return JSON.parse(text);
      } catch {
        throw new ApiError(`Unexpected response for ${path}`, 'bad_response');
      }
    }

    return {
      async getUserStatus() {
        const body = await getJson('/listener/user-status/');
        return { loggedIn: !!(body && body.logged_in) };
      },
      async getFavorites() {
        const body = await getJson('/c/m/json/favorites/');
        if (!body || body.status !== 'ok') throw new ApiError('Could not load favorites', 'bad_response');
        return (body.channels || []).map(mapChannel);
      },
      async getPlaylist(channel) {
        const body = await getJson(`/playlist/json/${encodeURIComponent(channel.id)}/?ando=${encodeURIComponent(channel.andoid)}`);
        if (!Array.isArray(body)) {
          if (body && body.reason === 'exceeded_daily_limits') throw new DailyLimitError();
          throw new ApiError('Playlist error', body && body.reason);
        }
        return body.filter((t) => !isAd(t)).map(mapTrack);
      },
    };
  }

  return { createClient, trackAudioUrl, trackArtUrl, isAd, ApiError, DailyLimitError };
});
