# AccuRadio Player Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans. Steps use checkbox syntax.

**Goal:** Popup shows favorite channels from the user's AccuRadio session, plays a channel in an offscreen document with controls; Stage B adds an in-popup login form.

**Spec:** `docs/superpowers/specs/2026-11-27-accuradio-player-design.md`; API facts: `docs/superpowers/specs/recon-accuradio-api.md`.

**Tech Stack:** MV3, plain JS (classic scripts or ES modules with `"type":"module"` service worker), Playwright (host + Docker), `node --test` for pure-module unit tests.

## Global Constraints
- No build step; no new runtime dependencies. Host permission only `https://www.accuradio.com/*` plus the audio CDN host `https://d1qg6pckcqcdk0.cloudfront.net/*` and `https://cdn.accuradio.com/*` if needed for fetching; permissions `offscreen` (and `storage` only if needed).
- Never log or persist credentials. Never bypass ads/limits; surface `exceeded_daily_limits`.
- All network in automated tests is stubbed (`context.route`); no live AccuRadio calls, no real accounts.

## Review Focus
- Logged out / expired session: popup shows logged-out state, not an empty list or crash.
- Popup closed during playback, reopened: shows current now-playing state.
- Playlist item is an ad placeholder (`track_artist:"runspot"`): skipped, never played.
- Daily skip limit / playlist error: readable message, player not stuck.
- Service worker restarts while audio plays: state recovers from the offscreen document.

---

## Stage A — session-based favorites and playback

### Task 1: API client (`extension/lib/accuradio.js`)
**Interfaces (produces):** `createClient(fetchFn)` returning `{ getUserStatus(): Promise<{loggedIn:boolean}>, getFavorites(): Promise<Channel[]>, getPlaylist(channel): Promise<Track[]> }`; `trackAudioUrl(track): string`, `trackArtUrl(track): string|null`, `isAd(track): boolean`. `Channel = {id, andoid, title, art}`; `Track = {title, artist, album, duration, audioUrl, artUrl}` (ads filtered out by `getPlaylist`). All fetches use `credentials:'include'`. Field mapping per the recon doc.
- [ ] Failing `node --test` unit tests (`tests/unit/accuradio.test.js`) with recorded-shape fixtures: logged-out status, favorites mapping, playlist with ad items filtered, URL builders, `exceeded_daily_limits` → throws `DailyLimitError`.
- [ ] Implement; tests pass; commit.

### Task 2: Offscreen player and service worker
**Interfaces:** messages as in the spec. State shape: `{status:'idle'|'loading'|'playing'|'paused'|'error', channel, track, error}`. Offscreen creates `<audio>` (no `crossOrigin`), advances to the next non-ad track on `ended`/`next`, and posts `state`. Background creates the offscreen document on demand (`chrome.offscreen.createDocument`, reason `AUDIO_PLAYBACK`) and answers `getState`.
- [ ] Failing Playwright test: sending `play {channel}` with stubbed playlist + a stub WAV audio file results in state `playing` with the first non-ad track, then `next` advances; `pause` → `paused`.
- [ ] Implement `background.js`, `offscreen.html/js`; tests pass; commit.

### Task 3: Popup UI
**Interfaces:** consumes Tasks 1–2. Elements: `#state-logged-out`, `#favorites` (list of `button.channel`), `#now-playing` (`#np-title`, `#np-artist`, `#np-art`, `#np-channel`), `#btn-playpause`, `#btn-next`, `#error-message`. Logged-out view has `#open-login` that opens `https://www.accuradio.com/log-in` in a tab (Stage B replaces it with the form).
- [ ] Failing tests with stubbed API: logged-out stub → `#state-logged-out`; logged-in stub → favorites rendered; clicking a channel starts playback and shows now-playing + controls; reopening popup shows current state; ad items never shown; daily-limit and offline show `#error-message`.
- [ ] Implement; keep or update the existing popup tests (do not delete assertions that still apply); run host and Docker; commit.

### Task 4: Docs
- [ ] Update `CLAUDE.md` (architecture, message contract, testing notes incl. the AAC limitation) and commit.

## Stage B — in-popup login form (after Stage A review)
- `login(email, password)` in the client: `GET /listener/dj-csrf/`, then `POST /listener/dj-login/2014/?json=true` (FormData `email`,`password`, `X-CSRFToken`); returns `{ok, error}`; tests with stubbed routes only; add `declarativeNetRequest` Origin/Referer rewrite only if the user's manual test shows it is needed. Popup form `#login-form` replaces `#open-login`; password never stored or logged. The user verifies with their own account by hand.
