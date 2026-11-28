# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Goal

A Chrome extension (Manifest V3, plain JS, no build step) for https://www.accuradio.com/. The toolbar popup reads the user's existing accuradio.com browser session (`credentials: 'include'` + host permission), lists their favorite channels, and plays a chosen channel in an offscreen document with play/pause/next controls. Logged out, the popup offers a "Log in" button that opens AccuRadio's own `/log-in` page in a tab; the extension never touches credentials. An in-popup login form is Stage B of the plan and is not implemented.

Embedding AccuRadio's login in a popup iframe was tried and fails: the framed site renders its own error page. See `docs/superpowers/specs/spike-result.md` before reconsidering the embed.

Docs: design `docs/superpowers/specs/2026-11-27-accuradio-player-design.md`, plan `docs/superpowers/plans/2026-11-27-accuradio-player.md`, API facts (VERIFIED vs INFERRED) `docs/superpowers/specs/recon-accuradio-api.md`, history endpoint `docs/superpowers/specs/recon-accuradio-history.md`. Superseded: the 2026-11-26 login-popup design/plan.

## Commands

- `npm install && npx playwright install chromium`: one-time setup.
- `npm test`: unit tests, then the Playwright suite. Playwright launches a headed Chromium with `extension/` loaded, so a browser window appears briefly.
- `npm run test:unit`: pure-module tests via `node --test` (`tests/unit/*.test.js`, no browser).
- `npm run test:e2e` (`npx playwright test`): Playwright only. `npx playwright test -g "<test name>"` runs one test.
- `npm run test:docker`: `npm test` inside Docker (Playwright image, Xvfb started explicitly in the Dockerfile CMD; `xvfb-run` hangs as PID 1). Docker Desktop must be running; on Windows add `C:\Program Files\Docker\Docker\resources\bin` to PATH.

## Architecture

- Extension and toolbar icons come from the AccuRadio favicon at `extension/icons/source-180.png`. Regenerate them with `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/make-icons.ps1`.
- `extension/` is the unpacked extension (load it via chrome://extensions → Load unpacked). `extension/_metadata` is Chrome-generated and git-ignored.
- `lib/accuradio.js`: pure API client, a classic script that is also CommonJS (loaded by `<script>` in the popup and offscreen document, and by `node --test`). `createClient(fetchFn)` returns `getUserStatus()`, `getFavorites()`, `getChannelHistory()` (read-only `GET /c/m/json/channel/?s=2014` -> `{user_channels: [...]}`: the account's channel history as on the site's History page, most recent first, same shape as favorites, mapped with `mapChannel`), `getPlaylist(channel)`; also `isTrustedUrl`, `trackAudioUrl`, `trackSecondaryUrl`, `trackArtUrl`, `isAd`, `ApiError`, `DailyLimitError`. The playlist-supplied `primary`/`secondary` CDN bases are only trusted when https and on accuradio.com, `*.cloudfront.net` or `*.accuradio1.netdna-cdn.com`; otherwise `primary` falls back to the default CDN and `secondary` is null. Ad placeholders (`track_artist:"runspot"`, `ad_source`, `blank.xml`) are filtered out in `getPlaylist`. The API labels JSON as `text/html`, so responses are parsed from text.
- `lib/messages.js`: pure helpers shared by the worker, offscreen document and popup (classic script + CommonJS): `isTrustedSender(sender, runtime.id)` and `validateMessage(msg)` (payload shape per command).
- `background.js`: stateless service worker (permissions: `offscreen`, `storage`; host permission only `https://www.accuradio.com/*`, since element-based audio/image loading from the CDNs needs none). Creates the offscreen document on demand (`AUDIO_PLAYBACK`, guarded against concurrent creation, existence checked with `chrome.runtime.getContexts`) and forwards commands to it one at a time in arrival order (a promise chain, so a second `play` cannot overtake the first while the document is being created). Messages from other senders are ignored and malformed payloads are not executed (the sender gets the current state back). If creating or reaching the offscreen document fails it answers with an error state (code `unavailable`) so the popup shows a message instead of idle. It keeps no player state, so a service worker restart loses nothing. It also owns all `chrome.storage` writes for the player (the offscreen document has no `chrome.storage`): it persists the volume level and appends the played-songs list.
- `offscreen.html/js`: the source of truth for playback (pause during a pending playlist fetch holds playback until Resume; media events from a stale source are ignored; a track whose primary source errors is retried once from its secondary CDN before counting a failure). Owns the `<audio>` element (no `crossOrigin`; the CDN sends no CORS headers), the playlist queue and the state; fetches playlists; advances on `ended`/`next`; broadcasts state.
- `popup.html/js/css`: renders state; fetches user status and favorites itself; sends commands. Fixed 380x560 dark layout (palette tokens documented at the top of `popup.css`): header with sign-in status, Favorites | History | Played songs tabs (History = the account's AccuRadio channel history shown as the same channel cards as Favorites (click plays the channel), fetched each time the tab is selected or on open when it is the active tab, never polled, with logged-out/empty/error states; Played songs = the local list below) (`role=tablist`, arrow keys), scrolling panel, now-playing bar pinned at the bottom (play/pause, next, mute, volume slider). Buttons are icon-only: the play/pause label is the `aria-label` ('Play'/'Pause'), likewise mute ('Mute'/'Unmute'). Art tiles fall back to a colored initial tile when a channel has no art or the image fails. Sends are retried twice (250 ms) on 'Receiving end does not exist' (service worker waking). Playback continues when the popup closes; reopening asks the background for the current state.

### Message contract

Popup → background (`chrome.runtime.sendMessage`): `getState`, `play {channel}`, `pause`, `resume`, `next`, `volume {value: 0..1}` (raising it above 0 unmutes), `mute {muted}`, `playTrack {track}` (play one track with no channel, used by Played songs rows recorded without a channel; validated: `audioUrl` must pass `isTrustedUrl`; state has `channel: null`, the popup shows 'From your history', the track ends in `idle` with no playlist fetch, and it is recorded in the played songs under channelId `'history'` with its `audioUrl`); each is answered with the current state. Popup → background also sends `clearPlayed` (ordered with played-song writes; answered with nothing). Background → offscreen: the same message plus `target: 'offscreen'` (the offscreen document ignores anything without it, background ignores anything with it). Offscreen → everyone: `{type: 'state', state}` broadcast on every change.

State: `{status: 'idle'|'loading'|'playing'|'paused'|'error', channel, track, error, volume, muted, rev}` (`rev` is a clock-seeded counter bumped on every change; the popup drops any snapshot older than the one it shows, because a command response can arrive after a newer broadcast) (`volume` 0..1; when idle the background answers with the persisted volume). `channel = {id, andoid, title, art}` (or `null` while a history track plays), `track = {title, artist, album, year, duration, audioUrl, secondaryUrl, artUrl}`, `error = {code, message}` with codes `daily_limit`, `playlist`, `network`, `empty`, `blocked`, `playback`, `unavailable` (from the worker). A new `play` always recovers from `error`.

Offscreen → background: `{type: 'record', entry}` once per track that reaches `playing` (pause/resume does not re-record); the background appends it to the played songs.

### Storage (`chrome.storage.local`)

- `volume`: number 0..1 (slider 0-100, linear), restored on every `play`; defaults to 0.7 when nothing is stored, like the AccuRadio site (a stored 0 or 1 is respected). The mute flag is not persisted.
- `playedSongs`: newest-first array, capped at 50, of `{channelId, andoid, channelTitle, channelArt, title, artist, artUrl, playedAt}`; a track equal (channel+title+artist) to the newest entry is not re-added. Local only, no AccuRadio call. The popup reads it, listens to `storage.onChanged`, and its Clear played songs button sends `clearPlayed` to the worker. The key was previously `history`; the worker migrates it once on start (moves it to `playedSongs` unless that already exists, then removes `history`).
- `activeTab`: `'favorites'|'history'|'played'`, the popup's selected tab (any other stored value falls back to favorites).

## Testing notes

- Extensions only load in headed Chromium, hence the virtual display (Xvfb) in Docker.
- No test ever touches the real AccuRadio. `tests/helpers.js` `startStub()` runs a local HTTPS server (self-signed cert in `tests/certs/`, test-only) and `tests/fixtures.js` launches Chromium with `--host-resolver-rules` mapping `www.accuradio.com`, `cdn.accuradio.com`, `images.accuradio.com` and the audio CDN to it (everything else resolves to NOTFOUND) plus `--ignore-certificate-errors`. Tests configure it through the `api` fixture (`api.loggedIn`, `api.favorites`, `api.playlist`, `api.audioSeconds`) and assert `api.unexpected` is empty. `context.route` is NOT used because it cannot intercept the offscreen document's requests (verified), and an unstubbed offscreen fetch silently goes to the live site.
- Audio: Playwright's Chromium cannot decode AAC/m4a, so the stub serves a generated silent WAV for every `.m4a` URL. Real AAC playback and a real logged-in session can only be verified by hand in the user's own Chrome (unpacked extension, own account).
- `ServiceWorker.stopWorker` over CDP (see `stopServiceWorker` in `tests/helpers.js`) simulates a service worker restart; `context.serviceWorkers()` keeps listing a stopped worker, so don't use it to detect that.
- Tests that use `chrome.runtime.sendMessage` open `popup.html` as a tab to get an extension page.
- `tests/played.spec.js` and the volume tests in `tests/player.spec.js` read `chrome.storage.local` from an extension page (`page.evaluate`).
- Playwright only runs `*.spec.js` (`testMatch` in `playwright.config.js`), so `node --test` files must be named `*.test.js`.
