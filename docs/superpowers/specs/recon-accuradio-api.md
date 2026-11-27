# Recon: AccuRadio web API (read-only, anonymous)

Date: 2026-11-27. Host: https://www.accuradio.com (Cloudflare in front of Express SSR, Django-style backend).
Method: curl (about 25 paced requests, 2-3 s apart), reading the public JS bundles (`index.<hash>.js` React bundle, `legacy.js`, `player4.js`), and one headed Playwright session as an anonymous user (started a public channel, logged URLs/methods/status only; tokens redacted). No credentials were requested or entered. No 403/429/captcha was encountered.

Legend: VERIFIED = observed live. INFERRED = read from JS, not exercised (anything needing a logged-in session is INFERRED because we have no credentials).

## 0. Summary of the shape of the system

- Session auth is cookie-based (Django-style `csrftoken` + a session cookie set at login). There is no bearer/JWT token in the API calls we saw. INFERRED for the session cookie; VERIFIED for `csrftoken`.
- Data endpoints are plain JSON-over-HTTP under `/c/m/json/…`, `/playlist/json/…`, `/listener/…`. Many return `Content-Type: text/html` even though the body is JSON.
- Audio files are public, unauthenticated, directly addressable `.m4a` files on CloudFront. No token, referer, cookie or expiry needed. VERIFIED.
- The site has no public/official API and its Terms forbid unauthorized apps and automated access (section 4).

## 1. Login

### 1.1 Where the form lives (VERIFIED)
- `GET https://www.accuradio.com/log-in/` returns 200 HTML (React SSR). The form is `<form id="arLoginForm">` with inputs `email` (type email, autocomplete=username) and `password`. The same form also appears as a modal elsewhere in the site. There is also a Facebook login (`/listener/fb-login/`), not relevant here.
- The form is not a classic HTML POST. React intercepts submit and issues a `fetch`. There is no `action=` URL in the HTML.
- Client-side redirect observed once (VERIFIED, non-deterministic): loading `/alt-country/twang/` anonymously in Playwright ended up at `/log-in` after about 4 s in one run, but stayed put in two other runs. Possibly an A/B "login wall" experiment. Worth knowing but not blocking.

### 1.2 Submit call (INFERRED from the React bundle, `LoginForm` component)
```
POST https://www.accuradio.com/listener/dj-login/2014/?json=true
Content-Type: multipart/form-data  (FormData)
X-CSRFToken: <value of the csrftoken cookie, falling back to window.arcs>
fields: email=<email>  password=<password>
```
- Success (INFERRED): JSON with `is_valid: true` and `user: { unique_id, is_authenticated, email, ... }`. The client then stores `unique_id`, sets `localStorage.accuHasLoggedIn="true"`, and the SPA re-fetches state.
- Failure (INFERRED): JSON with `is_valid: false` and `error: "<message>"`. HTTP status not known (the client throws `"Server Error: <statusText>"` when `!res.ok`).
- Logout (INFERRED): `GET /listener/all-logout/` returns `{is_valid:true}`.
- Related, not needed: `/listener/dj-register/2014/`, `/listener/dj-recover/`, `/listener/dj-nopassword/2014/`, `/listener/dj-changepassword/2014/`, `/listener/dj-check-login/2014/` (email-exists probe used by the signup form).

### 1.3 CSRF
- Token source (VERIFIED): `GET /listener/dj-csrf/` returns a 32-char token as the response body and also sets `csrftoken=...; Max-Age=31449600; Path=/` (no `Secure`, no `HttpOnly`, no explicit SameSite, so Chrome treats it as Lax; Playwright reported `sameSite: Lax`). Any playlist call also set the cookie.
- The page HTML also embeds a token as `window.arcs = "..."` (VERIFIED present in the home HTML). The SPA sends `X-CSRFToken: Cookies.get('csrftoken') || window.arcs` on state-changing fetches (INFERRED from the bundle; observed as header present on `POST /c/m/json/channel/`, `/listener/track-sessions/`, `/listener/track-adbreaks/`, `/listener/track-history/` in Playwright).
- Whether Django enforces origin/referer checks on `dj-login` is NOT verified. I probed the one harmless public POST I found, `/listener/dj-check-login/2014/` (fake `@example.invalid` email), with matching Origin+Referer, with `Origin: chrome-extension://…`, and with no Origin / no token / no cookie: all returned 200 `{"status":"ok","has_account":"false"}`. So that endpoint is CSRF-exempt and says nothing about `dj-login`. I deliberately did not POST to `dj-login` (would mean sending credentials, even fake ones, to the real login endpoint).

### 1.4 Captcha / bot protection (login)
- No captcha/reCAPTCHA/hCaptcha/Turnstile script or widget in the login page HTML or in the bundles. The only hit is a leftover CSS class `.captcha-container`. (VERIFIED by grep of the login HTML and all four bundles.)
- Cloudflare is in front (`Server: cloudflare`, `/cdn-cgi/rum` beacon) but curl with a normal Chrome UA got 200 on every page and API call, with no challenge. A Cloudflare Bot Management challenge could still appear on a login POST from an unusual client; not testable without posting.

### 1.5 Can an extension SW/popup with host_permissions call it and get the session cookie? (INFERRED, needs a one-request test)
- CORS: not an obstacle for extension contexts holding `host_permissions: https://www.accuradio.com/*`. Host permissions let the SW/offscreen/popup read cross-origin responses. (Note the site itself does not send CORS headers on `/listener/*`; only `/c/m/json/genre/` and the VAST endpoint were seen to send `access-control-allow-origin: *`.)
- Cookies: with `fetch(url, {credentials:'include'})` from an extension context with host permission, Chrome sends and stores the site's cookies in the normal cookie jar (the same jar the user's tabs use). The CSRF cookie is Lax; the session cookie's SameSite/HttpOnly attributes are unknown until a login is observed. Because the cookie is set by a response to a request the extension itself made to a host it has permission for, it should be stored and be visible to the user's normal accuradio.com tabs. Previous spike (docs/superpowers/specs/spike-result.md) found AccuRadio's other cookies are `SameSite=None; Secure`, unpartitioned.
- Risk: Django rejects POSTs whose `Origin` header does not match when `Origin` is present (Django 4+). A fetch from an extension page sends `Origin: chrome-extension://<id>`. If `dj-login` enforces this, you must rewrite `Origin` and `Referer` to `https://www.accuradio.com` with a `declarativeNetRequest` modifyHeaders rule (the earlier spike showed DNR can set Origin/Referer). Not verified for `dj-login`; find out with the first real login attempt.
- Safe test for the implementer: (1) `fetch('/listener/dj-csrf/', {credentials:'include'})`, (2) POST `dj-login` with the user's own credentials, (3) `chrome.cookies.getAll({domain:'accuradio.com'})` to see the new session cookie and its flags, (4) `GET /listener/user-status/`.

## 2. Identifying the user, favorites

### 2.1 User identification
- `GET /listener/user-status/` returns `{"logged_in": false}` anonymously (VERIFIED). Logged in (INFERRED from `legacy.js`): `{logged_in:true, username, unique_id, email, displayName?}`.
- The SSR HTML embeds `window.__PRELOADED_STATE__` with `user.favorites`, `user.userStats.isAuthenticated`, `window.uL`, `window.cUserEmail`, `window.accuUserId` computed from the request cookies. (VERIFIED the structure exists anonymously: `isAuthenticated:false`, empty email.)
- The only auth mechanism observed is the session cookie plus `X-CSRFToken` on writes. No `Authorization` header.

### 2.2 Favorites
```
GET https://www.accuradio.com/c/m/json/favorites/
```
- VERIFIED anonymously: HTTP 200 (content-type text/html, body JSON) `{"status":"ok","channels":[ {...} ]}`. Anonymous users get only the default "Five-Star Radio" channel (`_id.$oid = 5881365fab53e36031dbead9`, `disabled: true`, `visibility: public`, `andoid: 769`, `oldid: 4605`).
- Logged in (INFERRED): same endpoint, session cookie identifies the user, `channels` is the array of the user's favorited channels (`SET_FAVORITES` reducer takes `res.channels`). Each element has the same channel-object shape as below.
- Add/remove (INFERRED): `POST /c/m/json/favorites/add/` and `/c/m/json/favorites/remove/` with FormData `c=<channel _id.$oid>` and `X-CSRFToken`.
- Also (INFERRED): `GET /c/m/json/channel/?s=2014` returns "My channels" (`user_channels`, `related`); anonymous returned `{}` (VERIFIED). HTML fragments exist at `/c/m/html/favorites/`.

Channel object fields (VERIFIED from the genre endpoint and the favorites response):
`_id.$oid` (the channel id used for playback), `oldid` (integer), `andoid` (integer, the "ando"/station id used in playback params, e.g. 779), `name`, `description`, `genres`, `spotschedule`, `track_count`, `user.$oid`, `visibility`, `disabled`, `playable`. Tile art: `https://images.accuradio.com/tiles/default/<oldid>.jpg` (INFERRED from bundle).

Other public catalogue endpoints (VERIFIED): `GET /c/m/json/genre/?param=<genre param>` e.g. `param=twang` returns `{_id,name,param,canonical_url,channels:[...]}` (200, `Access-Control-Allow-Origin: *`, `Cache-Control: max-age=3600`). Genre list is in the homepage `__PRELOADED_STATE__.content.genres`. `GET /c/m/json/channel_search/?k=<q>&q=true&w=true`, `/c/m/json/similar/<id>/`, `/c/m/json/channel/<id>/?details=true` (INFERRED).
Note: the same named channel has different `_id`s in different contexts (the genre endpoint gave Twang as 4e38562077d9e7463600006a; the page played it as 6b09552b44d797003b13ca7d). Both returned playlists (VERIFIED), so use the id from whichever list you are given.

## 3. Playback

### 3.1 Getting the track list (VERIFIED, anonymous, no cookies)
```
GET https://www.accuradio.com/playlist/json/<channelId>/?ando=<andoid>&intro=true&spotschedule=<hex>&fa=null&rand=<float>
```
- The minimal form `?ando=779` also worked (200, 45 items). Response: a bare JSON array (content-type text/html), about 45 items per call: about 32 tracks interleaved with ad placeholders. The client consumes it with `playlist.shift()`; when empty it calls the endpoint again (INFERRED, `player4.js`).
- Errors (INFERRED, `player4.js`): object `{status:"error", reason:"not_enough_songs"|"exceeded_daily_limits"|...}`. `exceeded_daily_limits` = per-user daily listening cap ("extreme listening sessions"; the royalty message).
- Track item (VERIFIED keys): `title`, `track_artist`, `duration` (seconds, float), `fn` (path without extension, e.g. `twang/treschicas_bloomredtheordina_11slipsoeasily`), `primary` (CDN base `https://d1qg6pckcqcdk0.cloudfront.net/`), `secondary` (fallback CDN `https://accuradiom4a32.accuradio1.netdna-cdn.com/`), `_id.$oid`, `album{title,cdcover,year,label,...}`, `artist{artistdisplay,...}`, `composer`, `listfrom`.
- Ad/sweeper item (VERIFIED): `track_artist:"runspot"`, `title:"sweeper"`, `ad_source:"adswizz"|"runspot"`, `fn_as` (AdsWizz VAST URL) or `fn_ar` (`/sweeper/json/fetch/...`), `fn` pointing at `https://www.accuradio.com/static/xml/blank.xml`. In the sample, ad slots at indices 0, 5, 6, 11, 16, 17, ... (13 of 45). The site's player runs these as VAST audio ads (adswizz.com, tritondigital), calls `/listener/track-adbreaks/`, and fires ad impression/quartile beacons itself.

### 3.2 Audio URL (VERIFIED)
- Stream URL = `primary + fn + ".m4a"`, e.g. `https://d1qg6pckcqcdk0.cloudfront.net/twang/<name>.m4a` (fallback: `secondary + fn + ".m4a"`).
- Plain HTTP progressive download of an MP4/AAC file, not HLS/DASH: `Content-Type: audio/x-m4a`, `Accept-Ranges: bytes`, `ftypmp42` header, `Server: AmazonS3` behind CloudFront. Size 1,047,010 bytes for 260 s, so about 32 kbps AAC (the secondary host is literally named `accuradiom4a32`).
- A plain `curl` with no cookies, no Referer and no token got 200 and 206 range responses. In Playwright the site's own `<audio>` requested it with `Range: bytes=0-` and got 206. No signature, no expiry parameter, no `Set-Cookie`. No `Access-Control-Allow-Origin` was returned on the m4a, which is irrelevant for an `<audio src>` element (no `crossOrigin` attribute is set by the site either; do not set one).
- Therefore an `<audio>` element in an extension offscreen document can play it directly (`audio.src = url`). Only caveat: do not use `crossOrigin="anonymous"` / WebAudio capture of it, since CORS headers are absent. The extension origin needs no host permission for plain media loads; host permission for `d1qg6pckcqcdk0.cloudfront.net` is only needed if you want to `fetch()` it.
- Whether a logged-in/premium playlist uses different CDNs or auth: INFERRED to be the same (the player code has a single URL-building path for all users), unverified.

### 3.3 Now-playing metadata (VERIFIED)
From the track item: title = `title`, artist = `track_artist`, album = `album.title`, duration = `duration`. Cover art = `https://cdn.accuradio.com/static/images/covers300` + lowercase(`album.cdcover`) (VERIFIED: the site set `navigator.mediaSession.metadata.artwork` to `https://cdn.accuradio.com/static/images/covers300/covers/a-f/fulksrobbie_13hillbillygiants.jpg`; `covers155` also used). The site sets `<img referrerPolicy="no-referrer">` for covers.

### 3.4 Skip, limits, ads
- Skip (INFERRED, `legacy.js`): purely client-side: the player advances to the next playlist item. The site then (a) `POST /listener/track-skip/` with `t` (track id), `c` (channel id), `s` (seconds played), `d` (duration) for royalty/analytics, and (b) hides the skip button for a cooldown of `skipsInHour` seconds clamped to 5-30 s (resets after 4 minutes). Toast text says "Enjoy unlimited skips!". The cooldown is client-side; the server does not appear to refuse skips. An extension player would not need to call `track-skip`, but not calling it means the site's usage/royalty accounting is not informed.
- Daily cap: `exceeded_daily_limits` error from the playlist endpoint (INFERRED).
- Reporting calls the site makes during playback (VERIFIED seen with `X-CSRFToken` header in Playwright): `POST /listener/track-sessions/`, `/listener/track-history/` (when audio becomes playable), `/listener/track-adbreaks/`, `/listener/track-listening-duration/` (periodic, INFERRED), `GET /listener/rating/?t=<track>&w=1`; and `POST /c/m/json/channel/` (channel launch). Rating: `POST /listener/rating/` FormData `t,v,w,c` (INFERRED).
- Ads: pre-roll/mid-roll are separate VAST audio ad items in the playlist, played by client code. The audio files are not stitched with ads. An extension can simply play only the items with `track_artist !== "runspot"`, but that is skipping the ad system (see section 4, ToS). In the Playwright run the first audible item was a song, not an ad (the anonymous site did not block).
- Expiry: no expiry seen on the audio URLs. The playlist is regenerated per request (`rand` param); ids in it are stable.

## 4. Blockers and risks

1. Terms of use (VERIFIED text, https://accuradio.zendesk.com/hc/en-us/articles/360001468073-AccuRadio-Terms-Conditions, "Last Updated April 5, 2018"), section VII Restrictions: you shall not "(a) access or use the Services through an application or means not authorized by AccuRadio", "(b) reverse engineer ... the structure or organization of the Services", "(d) ... intercept, or create any derivative works of the Services", "(i) use any systems or means, automated or otherwise, to access, acquire, copy, scrape, harvest, or monitor any part of the Services", "(j) circumvent any technological measures employed by or on behalf of AccuRadio", "(h) provide your username and password ... to any third party". A third-party extension that logs in with the user's password and plays the stream in its own player outside the site is very likely "an application not authorized by AccuRadio". Stripping the ad items would worsen this. No public API or developer program was found (the site only publishes web, iOS, Android and some smart-device apps). robots.txt does not exist (`/robots.txt` returns the SPA HTML shell).
2. Cloudflare: present (`Server: cloudflare`) but no challenge at modest, paced volume with a normal UA. Heavy or repetitive use, or a non-browser TLS fingerprint, may trigger Cloudflare bot rules; unknown. Not tested at volume (intentionally).
3. Cookies/SameSite: CSRF cookie is Lax and non-HttpOnly. The session cookie's attributes are unknown. Extension fetches with host permissions use the browser's main cookie jar, so a login made from the extension should also log the user in on accuradio.com tabs, and vice versa. Iframe/embedded login does not work (previous spike: framed pages return an error page).
4. CORS: not a blocker for extension contexts with host permissions. The site's pages themselves do not rely on CORS for these endpoints (same origin).
5. Origin/Referer checks on `dj-login` and other POSTs: unknown (see 1.3); mitigation is a DNR header rewrite.
6. Daily listening limit and per-user royalty enforcement (`exceeded_daily_limits`); server-side analytics beacons (`track-*`) may flag a client that never calls them.
7. Unversioned internal API: paths contain `2014` and the bundle hash changes on deploys. Endpoints may change without notice.
8. Observed non-deterministic redirect of anonymous visitors to `/log-in` (1 of 3 Playwright runs).

## 5. Recommendation

- Technically feasible with the extension's own form login (INFERRED): `GET /listener/dj-csrf/` then `POST /listener/dj-login/2014/?json=true` (FormData email/password, `X-CSRFToken`, with `credentials:'include'`), then `GET /c/m/json/favorites/` for the list, `GET /playlist/json/<id>/?ando=<andoid>` for tracks, and play `primary+fn+.m4a` in an offscreen `<audio>`. Verified pieces: CSRF token fetch, favorites/playlist/genre JSON shapes, direct unauthenticated audio. Unverified pieces: the login response shape, session cookie flags, Origin enforcement on `dj-login`. Plan for an Origin/Referer rewrite via declarativeNetRequest if the first attempt returns 403.
- Lower-risk alternative: do not handle the password at all. Keep the existing "open the real log-in page in a tab" flow (from the spike), then rely on the browser's existing session: the extension calls `/listener/user-status/` and `/c/m/json/favorites/` with `credentials:'include'` and host permission (the cookie is attached automatically; the extension does not need the `cookies` permission to use it). This avoids ToS item (h)-style password handling, avoids CSRF/Origin guesswork for login, and avoids any captcha that might one day be added to the form. Playback still needs only the public m4a and playlist endpoints.
- Both options are exposed to the ToS issue in section 4.1; this is a legal/product decision for the owner, not a technical blocker. For personal, non-published use, "read the existing session + play the public m4a, keep the ad items playing (or at least still call `track-skip`/`track-history`)" is the least intrusive design. Publishing to the Chrome Web Store would be hard to defend under VII(a).
- Next verification steps (need the owner's own account, ideally done by the owner): (1) login POST from the extension SW and inspect the `Set-Cookie` and body; (2) logged-in `GET /c/m/json/favorites/` shape; (3) confirm playback of a favorite with the session cookie (any difference in playlist items or ad handling).
