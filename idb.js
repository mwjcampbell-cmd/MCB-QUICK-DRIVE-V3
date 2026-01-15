// Tiny IndexedDB helper (no deps)
export function openDB(dbName, version, { upgrade } = {}) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(dbName, version);
    req.onupgradeneeded = (e) => upgrade?.(req.result, e.oldVersion, e.newVersion, req.transaction);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function tx(db, storeNames, mode = 'readonly') {
  const t = db.transaction(storeNames, mode);
  const stores = Array.isArray(storeNames) ? storeNames.map(n => t.objectStore(n)) : [t.objectStore(storeNames)];
  return { t, stores, done: new Promise((res, rej) => { t.oncomplete = () => res(); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error); }) };
}

export function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
