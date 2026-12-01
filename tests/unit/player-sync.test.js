const test = require('node:test');
const assert = require('node:assert/strict');
const { nextStateOnMediaEvent } = require('../../extension/lib/player-sync');
const { validateMessage } = require('../../extension/lib/messages');

test('external media events synchronize playback for the current source', () => {
  assert.equal(nextStateOnMediaEvent('playing', 'pause', { current: true, paused: true }), 'paused');
  assert.equal(nextStateOnMediaEvent('loading', 'pause', { current: true, paused: true }), 'paused');
  assert.equal(nextStateOnMediaEvent('paused', 'play', { current: true, paused: false }), 'playing');
});

test('own pauses, ended tracks, stale sources and queued events leave intent intact', () => {
  for (const flags of [{ ownPause: true }, { ended: true }, { current: false }, { paused: false }]) {
    assert.equal(nextStateOnMediaEvent('playing', 'pause', { current: true, paused: true, ...flags }), 'playing');
  }
  assert.equal(nextStateOnMediaEvent('loading', 'play', { current: true, paused: false }), 'loading');
  assert.equal(nextStateOnMediaEvent('idle', 'play', { current: true, paused: false }), 'idle');
});

test('stop is a valid player command', () => {
  assert.equal(validateMessage({ type: 'stop' }), true);
});
