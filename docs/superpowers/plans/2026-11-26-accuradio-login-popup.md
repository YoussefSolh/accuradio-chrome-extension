# AccuRadio Login Popup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Chrome extension whose toolbar popup lets the user log in to accuradio.com, with a Dockerized Chrome + Playwright test environment.

**Architecture:** MV3 extension with a `default_popup` page. The popup embeds AccuRadio's login in an iframe if a spike proves that works; otherwise it shows a button that opens AccuRadio's login in a tab. Tests launch headed Chromium with the extension loaded, inside Docker under Xvfb.

**Tech Stack:** Manifest V3, plain JS, Node, Playwright test runner, Docker (Playwright base image + Xvfb).

**Spec:** `docs/superpowers/specs/2026-11-26-accuradio-login-popup-design.md`

## Global Constraints

- Manifest V3, plain JS, no build step.
- Only the `www.accuradio.com` host; no credentials read, stored or sent by the extension.
- Popup about 400x600 px.
- Tests run headed under Xvfb (extensions don't load in old headless).

## Review Focus

- Network unavailable or AccuRadio unreachable: popup shows a readable message, not a blank frame.
- Iframe blocked by framing/CSP: popup falls back to the "Log in" button rather than an empty area.
- Third-party cookies blocked: login in popup must not falsely look successful (verify against the real site).
- Popup opened repeatedly: no duplicate tabs or stale state.
- Docker not running or image not built: `npm test` fails with a clear message.

---

### Task 1: Scaffold, popup, and test harness

**Files:**
- Create: `package.json`, `.gitignore`, `playwright.config.js`
- Create: `extension/manifest.json`, `extension/popup.html`, `extension/popup.js`, `extension/popup.css`
- Test: `tests/popup.spec.js`, `tests/fixtures.js`

**Interfaces:**
- Produces: `tests/fixtures.js` exporting `test` and `expect` where `test` provides fixtures `context` (persistent headed Chromium with `extension/` loaded) and `extensionId: string`.
- Produces: popup page at `chrome-extension://<id>/popup.html`.

- [ ] **Step 1: `git init`; create `package.json` (devDependency `@playwright/test`, scripts `test`, `test:docker`), `.gitignore` (`node_modules`, `test-results`).**
- [ ] **Step 2: Write failing test `popup page loads with title "AccuRadio Login"`** in `tests/popup.spec.js` using the fixtures: open `popup.html`, assert `page.title()` equals `AccuRadio Login`.
- [ ] **Step 3: Run `npx playwright test` → FAIL (no extension).**
- [ ] **Step 4: Implement the fixtures (`launchPersistentContext` with `--disable-extensions-except` and `--load-extension`, id from the service worker or `chrome://extensions` URL), `manifest.json` (MV3, `action.default_popup: popup.html`, host permission `https://www.accuradio.com/*`), and a minimal popup.**
- [ ] **Step 5: Run → PASS. Commit.**

### Task 2: Spike — can AccuRadio login be embedded?

**Files:**
- Create: `tests/spike-embed.spec.js` (throwaway, labeled `SPIKE`)

**Interfaces:**
- Consumes: Task 1 fixtures.
- Produces: a written verdict in `docs/superpowers/specs/spike-result.md`: embed URL, whether the frame loads, whether login UI is reachable, whether the cookie persists on a top-level accuradio.com page (use a test account only if the user supplies one; otherwise verify cookie behavior via `context.cookies()` after a frame load).

- [ ] **Step 1: Add an iframe to the popup pointing at `https://www.accuradio.com/` (candidate URL) and record: frame load result, console/CSP errors, `X-Frame-Options`/CSP seen in responses, whether the login modal can be triggered inside the frame, and cookies set (and whether partitioned).**
- [ ] **Step 2: Write the verdict file with a decision: `embed` or `fallback`.**
- [ ] **Step 3: Commit.**

### Task 3: Ship the chosen login UI

**Files:**
- Modify: `extension/popup.html`, `extension/popup.js`, `extension/popup.css`, `extension/manifest.json` (add `declarativeNetRequest` rules file only if the spike proves it is needed and safe)
- Test: `tests/popup.spec.js`

**Interfaces:**
- Consumes: spike verdict.
- Produces: popup with either the embedded frame (`#login-frame`) or a `#login-button` that calls `chrome.tabs.create({ url: LOGIN_URL })`.

- [ ] **Step 1: Write failing tests for the chosen path** (embed: `#login-frame` exists with host `www.accuradio.com`; fallback: clicking `#login-button` opens a new tab on `www.accuradio.com`). Also a test that an unreachable frame/offline state shows `#error-message`.
- [ ] **Step 2: Run → FAIL. Step 3: Implement. Step 4: Run → PASS. Step 5: Commit.**

### Task 4: Docker environment

**Files:**
- Create: `Dockerfile`, `docker-compose.yml`, `.dockerignore`

**Interfaces:**
- Produces: `npm run test:docker` building the image (Playwright base image, `xvfb-run`) and running the suite headed under Xvfb.

- [ ] **Step 1: Write the Dockerfile (Playwright jammy image, `npm ci`, entry `xvfb-run -a npx playwright test`) and compose service mounting `test-results/`.**
- [ ] **Step 2: Run `npm run test:docker` → all tests PASS inside the container.** If Docker is not installed on the host, record this as a blocker; the suite still runs on the host via `npm test`.
- [ ] **Step 3: Commit.**

### Task 5: Documentation

**Files:**
- Modify: `CLAUDE.md`

- [ ] **Step 1: Replace "Current state" and "Commands" with the real commands (`npm test`, `npm run test:docker`, single test via `npx playwright test -g "<name>"`), how to load the unpacked extension, and the spike verdict summary.**
- [ ] **Step 2: Commit.**
