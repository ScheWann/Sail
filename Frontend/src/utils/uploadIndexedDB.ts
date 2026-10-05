import type { HicContact } from './parsers';

const DB_NAME = 'Sail-Tracks';
// Version 3 drops LEGACY_TRACK_STORE, where earlier versions cached whole ENCODE bigWigs.
const DB_VERSION = 3;
const LEGACY_TRACK_STORE = 'track-files';
const UPLOAD_STORE = 'upload-sessions';

export interface UploadedTrack {
  name: string;
  /** Normalized bins, as drawn. */
  data: number[];
  /** Raw bins, which the formula score is computed from. */
  raw: number[];
}

export interface UploadSession {
  sessionId: string;
  positionCsvText: string;
  resolution: number;
  cellLine: string;
  chrId: string;
  startValue: number;
  endValue: number;
  sampleIds: number[];
  /** Sample opened when the URL names none; absent in sessions stored by older versions. */
  selectedSampleId?: number;
  /** Regulation distance threshold τ; absent in sessions stored by older versions. */
  regulationThreshold?: number;
  tracks: UploadedTrack[];
  /** ChromHMM bins CSV returned by the backend. */
  chromHMMProcessedCsv: string | null;
  /** Distance matrix (.npz) the enhancer analysis runs on. */
  distanceMatrixBlob: Blob | null;
  /** Drawn in the bottom-right half of the distance heatmap. */
  hicData?: HicContact[] | null;
}

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(UPLOAD_STORE)) {
        db.createObjectStore(UPLOAD_STORE, { keyPath: 'sessionId' });
      }
      if (db.objectStoreNames.contains(LEGACY_TRACK_STORE)) {
        db.deleteObjectStore(LEGACY_TRACK_STORE);
      }
    };
  });
}

async function withUploadStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(UPLOAD_STORE, mode);
    const request = run(tx.objectStore(UPLOAD_STORE));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    const close = () => db.close();
    tx.oncomplete = close;
    tx.onabort = close;
  });
}

export async function storeUploadSession(session: UploadSession): Promise<void> {
  await withUploadStore('readwrite', (store) => store.put(session));
}

export async function getUploadSession(sessionId: string): Promise<UploadSession | null> {
  return (await withUploadStore<UploadSession | undefined>('readonly', (store) => store.get(sessionId))) ?? null;
}

export function getAllUploadSessions(): Promise<UploadSession[]> {
  return withUploadStore<UploadSession[]>('readonly', (store) => store.getAll());
}

export async function deleteUploadSession(sessionId: string): Promise<void> {
  await withUploadStore('readwrite', (store) => store.delete(sessionId));
}

export function generateSessionId(): string {
  return `upload_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`;
}
