/**
 * IndexedDB utilities for storing uploaded session data
 * (position CSV, bigwig tracks, chromHMM bigBed)
 */
import { openDB, UPLOAD_STORE } from './trackIndexedDB';

export interface UploadedTrack {
  name: string;
  blob: Blob;
  /** Processed binned data from backend (normalized) */
  data: number[];
  raw?: number[];
}

export interface UploadSession {
  sessionId: string;
  timestamp: number;
  // From 3D position CSV
  positionCsvText: string;
  resolution: number;
  cellLine: string;
  chrId: string;
  startValue: number;
  endValue: number;
  sampleIds: number[];
  /** User-selected sampleId when uploading - used when URL sampleId is missing (optional for backward compat) */
  selectedSampleId?: number;
  /** Regulation distance threshold τ entered when uploading (optional for backward compat) */
  regulationThreshold?: number;
  // Optional tracks (bigwig) - includes processed data for viewer
  tracks: UploadedTrack[];
  // Optional chromHMM bigBed - processed bins CSV
  chromHMMProcessedCsv: string | null;
  // Optional distance matrix (NPZ) - required for Enhancer Bins & Filter Combination
  distanceMatrixBlob: Blob | null;
  // Optional Hi-C CSV - controls heatmap below diagonal (lower triangle)
  hicData?: Array<{ ibp: number; jbp: number; fq: number; fdr: number; rawc: number }> | null;
}

export async function storeUploadSession(session: UploadSession): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(UPLOAD_STORE, 'readwrite');
    const store = tx.objectStore(UPLOAD_STORE);
    const request = store.put(session);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve();
    tx.oncomplete = () => db.close();
  });
}

export async function getUploadSession(sessionId: string): Promise<UploadSession | null> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(UPLOAD_STORE, 'readonly');
    const store = tx.objectStore(UPLOAD_STORE);
    const request = store.get(sessionId);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result ?? null);
    tx.oncomplete = () => db.close();
  });
}

export async function getAllUploadSessions(): Promise<UploadSession[]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(UPLOAD_STORE, 'readonly');
    const store = tx.objectStore(UPLOAD_STORE);
    const request = store.getAll();
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result ?? []);
    tx.oncomplete = () => db.close();
  });
}

export async function deleteUploadSession(sessionId: string): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(UPLOAD_STORE, 'readwrite');
    const store = tx.objectStore(UPLOAD_STORE);
    const request = store.delete(sessionId);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve();
    tx.oncomplete = () => db.close();
  });
}

export function generateSessionId(): string {
  return `upload_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`;
}
