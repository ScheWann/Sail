/**
 * IndexedDB utilities for caching ENCODE track files (bigWig)
 */
export const DB_NAME = 'ChromVIS-Tracks';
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

export interface CachedTrack {
  key: string;
  blob: Blob;
  url: string;
  accession: string;
  timestamp: number;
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
 * Store a track file blob in IndexedDB
 */
export async function storeTrackInIndexedDB(
  key: string,
  blob: Blob,
  url: string,
  accession: string
): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const item: CachedTrack = { key, blob, url, accession, timestamp: Date.now() };
    const request = store.put(item);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve();
    tx.oncomplete = () => db.close();
  });
}

/**
 * Retrieve a track file from IndexedDB
 */
export async function getTrackFromIndexedDB(key: string): Promise<Blob | null> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const request = store.get(key);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const result = request.result as CachedTrack | undefined;
      resolve(result?.blob ?? null);
    };
    tx.oncomplete = () => db.close();
  });
}

/**
 * Check if a track is cached in IndexedDB
 */
export async function hasTrackInIndexedDB(key: string): Promise<boolean> {
  const blob = await getTrackFromIndexedDB(key);
  return blob !== null;
}
