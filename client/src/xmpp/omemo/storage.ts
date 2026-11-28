// Key-value storage for OMEMO keys and sessions: IndexedDB in the browser (one database per
// account, values stored with structured clone so Uint8Array keys stay binary), memory in tests.

export interface KV {
  get<T = any>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  del(key: string): Promise<void>;
  keys(prefix: string): Promise<string[]>;
}

export class MemoryKV implements KV {
  map = new Map<string, unknown>();
  async get<T>(key: string) {
    const v = this.map.get(key);
    return v === undefined ? undefined : (structuredClone(v) as T);
  }
  async set(key: string, value: unknown) {
    this.map.set(key, structuredClone(value));
  }
  async del(key: string) {
    this.map.delete(key);
  }
  async keys(prefix: string) {
    return [...this.map.keys()].filter((k) => k.startsWith(prefix));
  }
}

export class IdbKV implements KV {
  private db: Promise<IDBDatabase>;
  constructor(name: string) {
    this.db = new Promise((resolve, reject) => {
      const req = indexedDB.open(name, 1);
      req.onupgradeneeded = () => req.result.createObjectStore('kv');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  private async run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
    const db = await this.db;
    return new Promise((resolve, reject) => {
      const tx = db.transaction('kv', mode);
      const req = fn(tx.objectStore('kv'));
      tx.oncomplete = () => resolve(req.result as T);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }
  get<T>(key: string) {
    return this.run<T | undefined>('readonly', (s) => s.get(key));
  }
  async set(key: string, value: unknown) {
    await this.run('readwrite', (s) => s.put(value, key));
  }
  async del(key: string) {
    await this.run('readwrite', (s) => s.delete(key));
  }
  async keys(prefix: string) {
    const all = await this.run<IDBValidKey[]>('readonly', (s) => s.getAllKeys(IDBKeyRange.bound(prefix, prefix + '￿')));
    return all.map(String);
  }
}

/** Storage of an account: IndexedDB when available, otherwise memory (keys lost on reload). */
export function accountStorage(bare: string): KV {
  return typeof indexedDB !== 'undefined' ? new IdbKV('xmppchat-omemo:' + bare) : new MemoryKV();
}
