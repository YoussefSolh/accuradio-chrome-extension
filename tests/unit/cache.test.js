const test = require('node:test');
const assert = require('node:assert/strict');
const Cache = require('../../extension/lib/cache');

test('cache age cutoffs are exclusive for serving and freshness', () => {
  const entry = Cache.makeEntry([], 'stub-a', 100);
  assert.deepEqual(entry, { fetchedAt: 100, accountId: 'stub-a', channels: [] });
  assert.equal(Cache.isFresh(entry, 119, 20), true);
  assert.equal(Cache.isFresh(entry, 120, 20), false);
  assert.equal(Cache.isExpired(entry, 120, 100), false);
  assert.equal(Cache.isExpired(entry, 200, 100), true);
  assert.equal(Cache.isExpired(null, 100, 100), true);
});

test('local entries are scoped to the verified account and cleared on change or logout', async () => {
  const data = {};
  const storage = {
    get: async (keys) => Object.fromEntries([keys].flat().map((key) => [key, data[key]])),
    set: async (patch) => Object.assign(data, patch),
    remove: async (keys) => [keys].flat().forEach((key) => delete data[key]),
  };
  const entry = Cache.makeEntry([], 'stub-a', 100);
  await Cache.write(storage, 'favorites', entry);
  await Cache.write(storage, 'history', entry);
  assert.deepEqual(await Cache.read(storage, 'history', 'stub-a', 100), entry);
  assert.equal(await Cache.read(storage, 'history', 'stub-b', 100), null);
  await Cache.reconcile(storage, 'stub-b');
  assert.deepEqual(data, {});
  await Cache.write(storage, 'favorites', entry);
  await Cache.reconcile(storage, null);
  assert.deepEqual(data, {});
});

function memoryStorage(data = {}) {
  return {
    data,
    get: async (keys) => Object.fromEntries([keys].flat().map((key) => [key, data[key]])),
    set: async (patch) => Object.assign(data, patch),
    remove: async (keys) => [keys].flat().forEach((key) => delete data[key]),
  };
}

test('markStale keeps the channels and account but forces a revalidation', async () => {
  const storage = memoryStorage();
  await Cache.markStale(storage, 'history'); // nothing saved: no entry is created
  assert.deepEqual(storage.data, {});
  const entry = Cache.makeEntry([{ id: 'c1' }], 'stub-a', 1000);
  await Cache.write(storage, 'history', entry);
  await Cache.write(storage, 'favorites', entry);
  await Cache.markStale(storage, 'history');
  const stale = await Cache.read(storage, 'history', 'stub-a', 1001);
  assert.deepEqual(stale, { ...entry, stale: true });
  assert.equal(Cache.isFresh(stale, 1001), false);
  assert.equal(Cache.isExpired(stale, 1001), false);
  assert.deepEqual(await Cache.read(storage, 'favorites', 'stub-a', 1001), entry);
  assert.equal(Cache.isFresh(Cache.makeEntry([], 'stub-a', 1001), 1001), true);
});

test('the last verified account is remembered and forgotten on logout', async () => {
  const storage = memoryStorage();
  assert.equal(await Cache.lastAccount(storage), null);
  await Cache.rememberAccount(storage, 'stub-a');
  assert.equal(await Cache.lastAccount(storage), 'stub-a');
  await Cache.rememberAccount(storage, null);
  assert.equal(await Cache.lastAccount(storage), null);
  assert.deepEqual(storage.data, {});
});
