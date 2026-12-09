import type { SavedArea } from './types';

/** Saved areas live in the browser's own database (IndexedDB) on this device. */
const DB = 'everytrail';
const STORE = 'areas';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => {
      db.close();
      resolve(req.result);
    };
    tx.onerror = tx.onabort = () => {
      db.close();
      reject(tx.error);
    };
  });
}

export const listAreas = async (): Promise<SavedArea[]> =>
  (await run<SavedArea[]>('readonly', (s) => s.getAll())).sort((x, y) => y.createdAt - x.createdAt);
export const getArea = (id: string) => run<SavedArea | undefined>('readonly', (s) => s.get(id));
export const saveArea = (a: SavedArea) => run('readwrite', (s) => s.put(a));
export const deleteArea = (id: string) => run('readwrite', (s) => s.delete(id));
