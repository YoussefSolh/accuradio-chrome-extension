# AccuRadio Player Popup — Design (supersedes the 2026-11-26 login-popup design)

## Intent
A toolbar popup that shows the user's AccuRadio favorite channels, plays a chosen channel without opening accuradio.com, and shows playback controls. Login should happen in the popup itself where possible.

## Decisions (user-approved)
- **Session first, form second.** Stage A reads the user's existing accuradio.com browser session (cookies via `credentials: 'include'` + host permission) to get login state and favorites. Stage B adds an in-popup login form (`dj-csrf` then `dj-login`), verified by the user by hand with their own account. If the form can't work, Stage A stays the working path.
- Source of truth for the API: `docs/superpowers/specs/recon-accuradio-api.md` (VERIFIED vs INFERRED marked there).

## Goals
- Popup states: logged out (explains, offers login), favorites list, now-playing with controls (play/pause, next, title/artist/art, channel name).
- Playback continues when the popup closes.
- Manifest V3, plain JS, no build step. Tests run on host and in Docker.

## Non-goals
- Chrome Web Store publication (the recon found terms-of-service conflicts; personal, unpacked use only).
- Ad playback, skip-limit bypass, downloading or saving audio, circumventing any technical measure. Respect `exceeded_daily_limits` by showing it.
- Storing the password anywhere (Stage B submits it once and discards it).

## Architecture
- `extension/lib/accuradio.js`: pure API client (user status, favorites, playlist, URL builders). `fetch` is injected so it is unit-testable.
- `extension/background.js`: service worker; owns player state, creates the offscreen document, routes messages between popup and offscreen.
- `extension/offscreen.html/js`: holds the `<audio>` element (reason `AUDIO_PLAYBACK`); walks the playlist, skipping ad placeholder items; reports state.
- `extension/popup.*`: renders state received from the service worker; sends commands.
- Messages (popup/offscreen ↔ background): `getState`, `play {channel}`, `pause`, `resume`, `next`, and broadcast `state`.

## Constraints and risks
- Undocumented internal API; may change without notice.
- Playwright's bundled Chromium cannot decode AAC/m4a, so automated tests stub the audio element or use a WAV fixture; real playback is verified manually in the user's Chrome.
- Terms of service section VII (see recon) restricts unauthorized apps and sharing passwords with third parties. Accepted by the user for personal use.
- Do not set `crossOrigin` on the audio element (the CDN file has no CORS headers).
