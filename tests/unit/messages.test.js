const test = require('node:test');
const assert = require('node:assert/strict');
const { isTrustedSender, validateMessage } = require('../../extension/lib/messages.js');

test('isTrustedSender only accepts messages from this extension', () => {
  assert.equal(isTrustedSender({ id: 'abc' }, 'abc'), true);
  assert.equal(isTrustedSender({ id: 'other' }, 'abc'), false);
  assert.equal(isTrustedSender({}, 'abc'), false);
  assert.equal(isTrustedSender(undefined, 'abc'), false);
  assert.equal(isTrustedSender({ id: undefined }, undefined), false);
});

const channel = { id: 'c1', andoid: 701, title: 'Twang', art: null };
const entry = {
  channelId: 'c1', andoid: 701, channelTitle: 'Twang', channelArt: null, title: 'S', artist: 'A',
  artUrl: 'https://cdn.accuradio.com/x.jpg', playedAt: 1,
};

test('validateMessage: payload-free commands', () => {
  for (const type of ['getState', 'pause', 'resume', 'next', 'clearPlayed']) assert.equal(validateMessage({ type }), true);
  assert.equal(validateMessage({ type: 'bogus' }), false);
  assert.equal(validateMessage(null), false);
  assert.equal(validateMessage('play'), false);
});

test('validateMessage: play needs a channel with id, andoid and title', () => {
  assert.equal(validateMessage({ type: 'play', channel }), true);
  assert.equal(validateMessage({ type: 'play', channel: { ...channel, art: 'https://images.accuradio.com/t.jpg' } }), true);
  for (const bad of [undefined, null, {}, { ...channel, id: '' }, { ...channel, id: 5 }, { ...channel, andoid: undefined },
    { ...channel, title: 7 }, { ...channel, art: 'javascript:alert(1)' }, 'x']) {
    assert.equal(validateMessage({ type: 'play', channel: bad }), false, JSON.stringify(bad));
  }
});

test('validateMessage: volume needs a finite number, mute a boolean', () => {
  assert.equal(validateMessage({ type: 'volume', value: 0.5 }), true);
  assert.equal(validateMessage({ type: 'volume', value: 5 }), true); // out of range is clamped, not rejected
  for (const bad of ['0.5', NaN, Infinity, null, undefined]) assert.equal(validateMessage({ type: 'volume', value: bad }), false);
  assert.equal(validateMessage({ type: 'mute', muted: true }), true);
  for (const bad of [1, 'true', undefined]) assert.equal(validateMessage({ type: 'mute', muted: bad }), false);
});

test('validateMessage: record needs a well-formed played-song entry', () => {
  assert.equal(validateMessage({ type: 'record', entry }), true);
  for (const bad of [undefined, {}, { ...entry, title: 1 }, { ...entry, playedAt: 'now' }, { ...entry, channelId: '' },
    { ...entry, artUrl: 'javascript:1' }, { ...entry, channelArt: 5 }]) {
    assert.equal(validateMessage({ type: 'record', entry: bad }), false, JSON.stringify(bad));
  }
});
