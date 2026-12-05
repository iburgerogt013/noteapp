// Opslag-backends. IndexedDB in de browser, een in-memory variant voor tests.

const STORES = ['docs', 'meta', 'history'];

export class MemoryBackend {
  constructor() {
    this.data = Object.fromEntries(STORES.map((s) => [s, new Map()]));
    this.seq = 0;
  }
  async get(store, key) {
    const v = this.data[store].get(key);
    return v === undefined ? undefined : structuredClone(v);
  }
  async put(store, value, key) {
    this.data[store].set(key ?? value.id, structuredClone(value));
  }
  async add(store, value) {
    const key = ++this.seq;
    this.data[store].set(key, { ...structuredClone(value), key });
    return key;
  }
  async del(store, key) {
    this.data[store].delete(key);
  }
  async all(store) {
    return [...this.data[store].values()].map((v) => structuredClone(v));
  }
  async allWhere(store, field, value) {
    return (await this.all(store)).filter((v) => v[field] === value);
  }
  async delWhere(store, field, value) {
    for (const [k, v] of this.data[store]) if (v[field] === value) this.data[store].delete(k);
  }
  async clearAll() {
    for (const s of STORES) this.data[s].clear();
  }
}

export class IdbBackend {
  static open(name = 'notitiekluis') {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(name, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore('docs', { keyPath: 'id' });
        db.createObjectStore('meta');
        const h = db.createObjectStore('history', { keyPath: 'key', autoIncrement: true });
        h.createIndex('noteId', 'noteId');
      };
      req.onsuccess = () => resolve(new IdbBackend(req.result));
      req.onerror = () => reject(req.error);
    });
  }

  constructor(db) {
    this.db = db;
  }

  _req(store, mode, fn) {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(store, mode);
      const r = fn(tx.objectStore(store));
      tx.oncomplete = () => resolve(r?.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }

  get(store, key) {
    return this._req(store, 'readonly', (s) => s.get(key));
  }
  put(store, value, key) {
    return this._req(store, 'readwrite', (s) => (store === 'meta' ? s.put(value, key) : s.put(value)));
  }
  add(store, value) {
    return this._req(store, 'readwrite', (s) => s.add(value));
  }
  del(store, key) {
    return this._req(store, 'readwrite', (s) => s.delete(key));
  }
  all(store) {
    return this._req(store, 'readonly', (s) => s.getAll());
  }
  allWhere(store, field, value) {
    return this._req(store, 'readonly', (s) => s.index(field).getAll(value));
  }
  delWhere(store, field, value) {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(store, 'readwrite');
      const req = tx.objectStore(store).index(field).openCursor(IDBKeyRange.only(value));
      req.onsuccess = () => {
        const c = req.result;
        if (c) {
          c.delete();
          c.continue();
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
  clearAll() {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(STORES, 'readwrite');
      for (const s of STORES) tx.objectStore(s).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
}
