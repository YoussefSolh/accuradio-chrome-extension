(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ChannelCache = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const TTL = 2 * 60 * 1000;
  const MAX_AGE = 7 * 24 * 60 * 60 * 1000;
  const keyFor = (name) => `cache:${name}`;
  const ACCOUNT_KEY = 'lastAccountId';
  const keys = ['favorites', 'history'].map(keyFor);

  function inAge(entry, now, ttlMs) {
    if (!entry || !Number.isFinite(entry.fetchedAt) || !Array.isArray(entry.channels)) return false;
    const age = now - entry.fetchedAt;
    return age >= 0 && age < ttlMs;
  }

  // A stale-marked entry is never fresh, but it is still shown (and kept) until it expires.
  const isFresh = (entry, now, ttlMs = TTL) => !entry?.stale && inAge(entry, now, ttlMs);
  const isExpired = (entry, now, maxAgeMs = MAX_AGE) => !inAge(entry, now, maxAgeMs);
  const makeEntry = (channels, accountId, now) => ({ fetchedAt: now, accountId, channels });

  async function read(storage, name, accountId, now = Date.now()) {
    if (!accountId) return null;
    const key = keyFor(name);
    const { [key]: entry } = await storage.get(key);
    return entry?.accountId === accountId && !isExpired(entry, now) ? entry : null;
  }

  const write = (storage, name, entry) => storage.set({ [keyFor(name)]: entry });
  // Keeps the channels (still shown while revalidating) but makes the entry count as not fresh.
  async function markStale(storage, name) {
    const key = keyFor(name);
    const { [key]: entry } = await storage.get(key);
    if (entry) await storage.set({ [key]: { ...entry, stale: true } });
  }

  // The last account whose status check succeeded; used to read the cache before verification or on failure.
  const lastAccount = async (storage) => (await storage.get(ACCOUNT_KEY))[ACCOUNT_KEY] || null;
  const rememberAccount = (storage, accountId) =>
    accountId ? storage.set({ [ACCOUNT_KEY]: accountId }) : storage.remove(ACCOUNT_KEY);

  const clear = (storage) => storage.remove(keys);

  async function reconcile(storage, accountId) {
    if (!accountId) return clear(storage);
    const entries = await storage.get(keys);
    const discarded = keys.filter((key) => entries[key] &&
      (entries[key].accountId !== accountId || isExpired(entries[key], Date.now())));
    if (discarded.length) await storage.remove(discarded);
  }

  return { isFresh, isExpired, makeEntry, read, write, markStale, lastAccount, rememberAccount, clear, reconcile };
});
