// Minimal IndexedDB storage. Everything stays on the phone.
const DB_NAME = 'carnet-de-vol';
const VERSION = 3;
let dbp = null;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('flights')) db.createObjectStore('flights', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('duties')) db.createObjectStore('duties', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('expenses')) db.createObjectStore('expenses', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('snapshots')) db.createObjectStore('snapshots', { keyPath: 'ts' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

function tx(store, mode, fn) {
  return open().then((db) => new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let result;
    Promise.resolve(fn(s)).then((r) => { result = r; });
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}

function reqP(r) {
  return new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
}

/** Called after every change to the logbook data (not for snapshots / internal meta). */
export const hooks = { onChange: null };
const INTERNAL_META = new Set(['lastBackup', 'changesSinceBackup', 'fxCache']);
const changed = (store, key) => {
  if (store === 'snapshots' || (store === 'meta' && INTERNAL_META.has(key))) return;
  try { hooks.onChange && hooks.onChange(store); } catch (e) { /* ignore */ }
};
const w = (store, fn, key) => tx(store, 'readwrite', fn).then((r) => { changed(store, key); return r; });

export const db = {
  all: (store) => tx(store, 'readonly', (s) => reqP(s.getAll())),
  put: (store, v) => w(store, (s) => { s.put(v); }),
  putMany: (store, arr) => w(store, (s) => { for (const v of arr) s.put(v); }),
  del: (store, key) => w(store, (s) => { s.delete(key); }),
  delMany: (store, keys) => w(store, (s) => { for (const k of keys) s.delete(k); }),
  clear: (store) => w(store, (s) => { s.clear(); }),
  async getMeta(key, def = null) {
    const v = await tx('meta', 'readonly', (s) => reqP(s.get(key)));
    return v ? v.value : def;
  },
  setMeta: (key, value) => w('meta', (s) => { s.put({ key, value }); }, key),
};

export async function requestPersistence() {
  try {
    if (navigator.storage && navigator.storage.persist) return await navigator.storage.persist();
  } catch (e) { /* ignore */ }
  return false;
}
