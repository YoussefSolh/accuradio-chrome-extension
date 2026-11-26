# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Goal

A Chrome extension (Manifest V3, plain JS, no build step) for https://www.accuradio.com/. Clicking the toolbar icon opens a popup with a "Log in" button that opens AccuRadio's login page (`/log-in`) in a tab. The extension never touches credentials.

Embedding AccuRadio's login in a popup iframe was tried and fails: the framed site renders its own error page. See `docs/superpowers/specs/spike-result.md` before reconsidering the embed. Design: `docs/superpowers/specs/2026-11-26-accuradio-login-popup-design.md`. Plan: `docs/superpowers/plans/2026-11-26-accuradio-login-popup.md`.

## Commands

- `npm install && npx playwright install chromium`: one-time setup.
- `npm test` (`npx playwright test`): run the suite. Tests launch a headed Chromium with `extension/` loaded, so a browser window appears briefly.
- `npx playwright test -g "<test name>"`: run a single test.
- `npm run test:docker`: the same suite in Docker (Playwright image, Xvfb started explicitly in the Dockerfile CMD; `xvfb-run` hangs as PID 1). Verified: 4 passed. Docker Desktop must be running.

## Architecture notes

- `extension/` is the unpacked extension (load it via chrome://extensions → Load unpacked). `extension/_metadata` is Chrome-generated and git-ignored.
- `extension/background.js` is an intentionally empty service worker. `tests/fixtures.js` reads the extension id from it, so don't remove it.
- Extensions only load in headed Chromium, hence the virtual display (Xvfb) in Docker.
- Process artifacts live under `docs/superpowers/`.
