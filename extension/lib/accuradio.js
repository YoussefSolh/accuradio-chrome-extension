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

  // The playlist supplies the CDN base URLs, so only trust https hosts we know serve AccuRadio audio.
  function trustedBase(value) {
    if (typeof value !== 'string') return null;
    let url;
    try {
      url = new URL(value);
    } catch {
      return null;
    }
    const host = url.hostname;
    const trusted = url.protocol === 'https:' && !url.username && !url.password && !url.port && (
      host === 'accuradio.com' || host.endsWith('.accuradio.com') ||
      host.endsWith('.cloudfront.net') || host.endsWith('.accuradio1.netdna-cdn.com'));
    if (!trusted) return null;
    return `https://${host}/`;
  }

  function isTrustedUrl(value) {
    return trustedBase(value) !== null && /^https:\/\//.test(value);
  }

  function trackAudioUrl(track) {
    return `${trustedBase(track.primary) || DEFAULT_CDN}${track.fn}.m4a`;
  }

  function trackSecondaryUrl(track) {
    const base = trustedBase(track.secondary);
    return base ? `${base}${track.fn}.m4a` : null;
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
      year: (t.album && Number.isFinite(t.album.year) ? t.album.year : null),
      audioUrl: trackAudioUrl(t),
      secondaryUrl: trackSecondaryUrl(t),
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
      // The signed-in user's song history (read-only). Items have no timestamp or channel and no
      // `primary`, so they play from the default CDN. See docs/superpowers/specs/recon-accuradio-history.md.
      async getSiteHistory() {
        const body = await getJson('/listener/track-history/?l=32'); // `l` is required: without it only 5 come back; 32 is the server cap; a non-numeric value is a 500
        if (!Array.isArray(body)) throw new ApiError('Could not load history', 'bad_response');
        return body.filter((t) => t && typeof t.fn === 'string' && t.fn && typeof t.title === 'string').map(mapTrack);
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

  return { createClient, isTrustedUrl, trackAudioUrl, trackSecondaryUrl, trackArtUrl, isAd, ApiError, DailyLimitError };
});
