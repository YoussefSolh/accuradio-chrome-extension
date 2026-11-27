# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Goal

A Chrome extension (Manifest V3, plain JS, no build step) for https://www.accuradio.com/. The toolbar popup reads the user's existing accuradio.com browser session (`credentials: 'include'` + host permission), lists their favorite channels, and plays a chosen channel in an offscreen document with play/pause/next controls. Logged out, the popup offers a "Log in" button that opens AccuRadio's own `/log-in` page in a tab; the extension never touches credentials. An in-popup login form is Stage B of the plan and is not implemented.

Embedding AccuRadio's login in a popup iframe was tried and fails: the framed site renders its own error page. See `docs/superpowers/specs/spike-result.md` before reconsidering the embed.

Docs: design `docs/superpowers/specs/2026-11-27-accuradio-player-design.md`, plan `docs/superpowers/plans/2026-11-27-accuradio-player.md`, API facts (VERIFIED vs INFERRED) `docs/superpowers/specs/recon-accuradio-api.md`. Superseded: the 2026-11-26 login-popup design/plan.

## Commands

- `npm install && npx playwright install chromium`: one-time setup.
- `npm test`: unit tests, then the Playwright suite. Playwright launches a headed Chromium with `extension/` loaded, so a browser window appears briefly.
- `npm run test:unit`: pure-module tests via `node --test` (`tests/unit/*.test.js`, no browser).
- `npm run test:e2e` (`npx playwright test`): Playwright only. `npx playwright test -g "<test name>"` runs one test.
- `npm run test:docker`: `npm test` inside Docker (Playwright image, Xvfb started explicitly in the Dockerfile CMD; `xvfb-run` hangs as PID 1). Docker Desktop must be running; on Windows add `C:\Program Files\Docker\Docker\resources\bin` to PATH.

## Architecture

- `extension/` is the unpacked extension (load it via chrome://extensions → Load unpacked). `extension/_metadata` is Chrome-generated and git-ignored.
- `lib/accuradio.js`: pure API client, a classic script that is also CommonJS (loaded by `<script>` in the popup and offscreen document, and by `node --test`). `createClient(fetchFn)` returns `getUserStatus()`, `getFavorites()`, `getPlaylist(channel)`; also `trackAudioUrl`, `trackArtUrl`, `isAd`, `ApiError`, `DailyLimitError`. Ad placeholders (`track_artist:"runspot"`, `ad_source`, `blank.xml`) are filtered out in `getPlaylist`. The API labels JSON as `text/html`, so responses are parsed from text.
- `background.js`: stateless service worker. Creates the offscreen document on demand (`AUDIO_PLAYBACK`, guarded against concurrent creation, existence checked with `chrome.runtime.getContexts`) and forwards commands to it. It keeps no player state, so a service worker restart loses nothing.
- `offscreen.html/js`: the source of truth for playback. Owns the `<audio>` element (no `crossOrigin`; the CDN sends no CORS headers), the playlist queue and the state; fetches playlists; advances on `ended`/`next`; broadcasts state.
- `popup.html/js/css`: renders state; fetches user status and favorites itself; sends commands. Playback continues when the popup closes; reopening asks the background for the current state.

### Message contract

Popup → background (`chrome.runtime.sendMessage`): `getState`, `play {channel}`, `pause`, `resume`, `next`; each is answered with the current state. Background → offscreen: the same message plus `target: 'offscreen'` (the offscreen document ignores anything without it, background ignores anything with it). Offscreen → everyone: `{type: 'state', state}` broadcast on every change.

State: `{status: 'idle'|'loading'|'playing'|'paused'|'error', channel, track, error}`. `channel = {id, andoid, title, art}`, `track = {title, artist, album, duration, audioUrl, artUrl}`, `error = {code, message}` with codes `daily_limit`, `playlist`, `network`, `empty`, `blocked`, `playback`. A new `play` always recovers from `error`.

## Testing notes

- Extensions only load in headed Chromium, hence the virtual display (Xvfb) in Docker.
- No test ever touches the real AccuRadio. `tests/helpers.js` `startStub()` runs a local HTTPS server (self-signed cert in `tests/certs/`, test-only) and `tests/fixtures.js` launches Chromium with `--host-resolver-rules` mapping `www.accuradio.com`, `cdn.accuradio.com`, `images.accuradio.com` and the audio CDN to it (everything else resolves to NOTFOUND) plus `--ignore-certificate-errors`. Tests configure it through the `api` fixture (`api.loggedIn`, `api.favorites`, `api.playlist`, `api.audioSeconds`) and assert `api.unexpected` is empty. `context.route` is NOT used because it cannot intercept the offscreen document's requests (verified), and an unstubbed offscreen fetch silently goes to the live site.
- Audio: Playwright's Chromium cannot decode AAC/m4a, so the stub serves a generated silent WAV for every `.m4a` URL. Real AAC playback and a real logged-in session can only be verified by hand in the user's own Chrome (unpacked extension, own account).
- `ServiceWorker.stopWorker` over CDP (see `stopServiceWorker` in `tests/helpers.js`) simulates a service worker restart; `context.serviceWorkers()` keeps listing a stopped worker, so don't use it to detect that.
- Tests that use `chrome.runtime.sendMessage` open `popup.html` as a tab to get an extension page.
- Playwright only runs `*.spec.js` (`testMatch` in `playwright.config.js`), so `node --test` files must be named `*.test.js`.
