# AccuRadio Login Popup — Design

## Intent
Clicking the extension's toolbar icon opens a dropdown popup that lets the user log in to https://www.accuradio.com/. The user wants login to be one click away from any tab, without hunting for the site's own login control.

## Goals
- Toolbar popup (`action.default_popup`), roughly 400x600 px.
- Login happens through AccuRadio's own UI, embedded in the popup. The extension never reads, stores or sends credentials.
- A login made in the popup is a real login on accuradio.com (shared session in the browser).
- Developed and tested in a Linux Docker container: real Chrome (headed, virtual display via Xvfb) driven by Playwright, with the extension loaded.

## Non-goals
- Playing audio, channel browsing, or any feature beyond login.
- Side panel or in-page drawer (user prefers the dropdown popup).
- Handling credentials, a custom login form, or calling undocumented AccuRadio login endpoints.
- Publishing to the Chrome Web Store.

## Anti-goals
- A popup that appears logged in while the real site is not (third-party cookie isolation).
- Anything that reads or exfiltrates the user's session or credentials.

## Constraints
- Manifest V3, plain JavaScript, no build step.
- Only the `www.accuradio.com` host and the minimum permissions needed.
- Unknown at design time: whether AccuRadio's login can be framed and whether its cookies persist from an extension-origin iframe. A spike decides (see Approaches).

## Approaches
1. **Popup embeds AccuRadio's login in an iframe (chosen, user-selected).** Most robust if framing and cookies work. Risk: cookie partitioning, and no standalone login URL (the site appears to use a modal on the homepage).
2. **Popup with a custom form posting to AccuRadio.** Rejected: undocumented endpoint, extension handles passwords.
3. **Popup with a "Log in" button that opens the site's own login.** Fallback if approach 1 fails the spike. Robust, minimal UI.

Build the spike first. If the embed works and a login persists on the real site, ship approach 1; otherwise ship approach 3. Both are within the approved direction.

## Left to the builder
Exact embed URL, any `declarativeNetRequest` rules needed, popup styling, test-selector details.
