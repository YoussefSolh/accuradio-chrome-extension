# Spike result: embedding AccuRadio login in the popup iframe

**Decision: `fallback`** (popup shows a "Log in" button that opens AccuRadio's login in a tab)

Run 2026-11-26 on Windows host, headed Chromium 159 via Playwright, extension loaded, no credentials entered.

## Findings
- Candidate URLs: `https://www.accuradio.com/` and `https://www.accuradio.com/log-in`, framed from `chrome-extension://<id>/popup.html`.
- Framing is not blocked at the HTTP level: responses were 200 with no `X-Frame-Options` and no `Content-Security-Policy`. No frame-busting; the frame stays in place.
- But the framed document is an AccuRadio error page ("We're sorry, AccuRadio has experienced a problem") for both URLs. No login UI is reachable inside the frame (no inputs, no Log in link). The same URLs loaded top-level in the same browser work: the homepage has a "Log in" link to `/log-in`, and `/log-in` has `email` and `password` inputs.
- The server (or its bot/embedding protection) therefore rejects the framed request. The framed request carries no `Referer`/`Origin`. A `declarativeNetRequest` rule setting `Referer` and `Origin` to `https://www.accuradio.com` on sub_frame requests did not change the result (the Sec-Fetch-* headers that identify an iframe load cannot be modified), so no safe DNR workaround was found.
- Cookies: the site sets `TESTCOOKIESENABLED`, `__gads`, `__gpi`, `__eoi`; all `SameSite=None; Secure`, none partitioned (no `partitionKey`). Cookie behavior is moot since no login can complete in the frame, and a framed login would risk the "looks logged in but is not" anti-goal.
- Console noise only from third-party ad calls (CORS on `api.rlcdn.com`); the page loads very heavy ad/sync iframes, so `load` never fires promptly inside the popup.

## Consequence
Ship approach 3: `#login-button` calls `chrome.tabs.create({ url: 'https://www.accuradio.com/log-in' })`, plus an `#error-message` state when offline. No `declarativeNetRequest` needed.
