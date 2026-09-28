/**
 * IndexedDB setup shared with uploadIndexedDB, plus ENCODE track URL helpers.
 */
export const DB_NAME = 'Sail-Tracks';
const DB_VERSION = 2;
export const STORE_NAME = 'track-files';
export const UPLOAD_STORE = 'upload-sessions';

export function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(UPLOAD_STORE)) {
        db.createObjectStore(UPLOAD_STORE, { keyPath: 'sessionId' });
      }
    };
  });
}

/**
 * Build full ENCODE track URL from trackUrl or HREF
 */
export function buildEncodeTrackUrl(record: { trackUrl?: string; HREF?: string; url?: string }): string | null {
  const path = record.trackUrl || record.HREF || record.url;
  if (!path || typeof path !== 'string') return null;
  const trimmed = path.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    return trimmed;
  }
  const base = 'https://www.encodeproject.org';
  return trimmed.startsWith('/') ? `${base}${trimmed}` : `${base}/${trimmed}`;
}

/**
 * ENCODE bigWigs used to be downloaded whole (often >1 GB each) and cached in this store. They
 * are now read remotely by the backend, so drop whatever earlier versions left behind.
 */
export async function clearCachedTrackFiles(): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const request = tx.objectStore(STORE_NAME).clear();
    request.onerror = () => reject(request.error);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
  });
}
