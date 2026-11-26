/** Round 24 — local, bounded Music Studio crash recovery.
 * Snapshots preserve the editable project and file/asset references, not SF2 or
 * audio PCM bytes. Audio files may still need relinking after a move/reinstall.
 */
import { isMusicProject, type MusicProject } from './project';

export type MusicRecovery = { project: MusicProject; path?: string; savedAt: number; version?: boolean };
const DATABASE = 'huelith-music-recovery-v1';
const STORE = 'projects';
const HISTORY_LIMIT = 5;
const CHECKPOINT_MS = 60_000;
const MAX_SNAPSHOT_BYTES = 12 * 1024 * 1024;

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('Music recovery storage is not available.'));
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Music recovery database failed to open.'));
  });
}
async function withStore(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => void): Promise<void> {
  const db = await openDatabase();
  try {
    return await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Music recovery operation failed.'));
      tx.onabort = () => reject(tx.error ?? new Error('Music recovery operation was aborted.'));
      try { operation(tx.objectStore(STORE)); } catch (error) { try { tx.abort(); } catch {} reject(error); }
    });
  } finally { db.close(); }
}
function recoveryKeys(id: string): { previous: string; historyPrefix: string } {
  return { previous: `${id}:previous`, historyPrefix: `${id}:version:` };
}
export async function storeMusicRecovery(project: MusicProject, path?: string): Promise<void> {
  if (!isMusicProject(project)) throw new Error('Cannot recover an invalid music composition.');
  if (path !== undefined && (typeof path !== 'string' || path.length > 4096)) throw new Error('Invalid music recovery path.');
  const size = new TextEncoder().encode(JSON.stringify(project)).byteLength;
  if (size > MAX_SNAPSHOT_BYTES) throw new Error('Music composition exceeds the local recovery size budget; save the project file.');
  const snapshot: MusicRecovery = { project: structuredClone(project), ...(path ? { path } : {}), savedAt: Date.now() };
  const keys = recoveryKeys(project.id);
  await withStore('readwrite', store => {
    const request = store.get(project.id);
    request.onsuccess = () => {
      const previous = request.result as MusicRecovery | undefined;
      if (previous && isMusicProject(previous.project)) {
        store.put({ ...previous, version: true }, keys.previous);
        if (Math.floor(previous.savedAt / CHECKPOINT_MS) < Math.floor(snapshot.savedAt / CHECKPOINT_MS)) {
          store.put({ ...previous, version: true }, `${keys.historyPrefix}${previous.savedAt}`);
          const versions = store.getAllKeys(IDBKeyRange.bound(keys.historyPrefix, `${keys.historyPrefix}\uffff`));
          versions.onsuccess = () => {
            // One extra history item can be created by this write; trim oldest.
            for (const key of versions.result.slice(0, -HISTORY_LIMIT)) store.delete(key);
          };
        }
      }
      store.put(snapshot, project.id);
    };
  });
}
export async function readMusicRecovery(): Promise<MusicRecovery[]> {
  let results: unknown[] = [];
  await withStore('readonly', store => {
    const request = store.getAll();
    request.onsuccess = () => { results = request.result as unknown[]; };
  });
  const valid = results.filter((item): item is MusicRecovery => {
    if (!item || typeof item !== 'object') return false;
    const record = item as Partial<MusicRecovery>;
    return isMusicProject(record.project) && typeof record.savedAt === 'number' &&
      Number.isFinite(record.savedAt) && record.savedAt > 0 &&
      (record.path === undefined || typeof record.path === 'string');
  }).sort((a,b) => b.savedAt - a.savedAt);
  return [...new Map(valid.map(item => [`${item.project.id}:${item.savedAt}`, item])).values()];
}
export async function clearMusicRecovery(id: string): Promise<void> {
  if (!id || id.length > 256) throw new Error('Invalid music recovery ID.');
  const keys = recoveryKeys(id);
  await withStore('readwrite', store => {
    const historical = store.getAllKeys(IDBKeyRange.bound(keys.historyPrefix, `${keys.historyPrefix}\uffff`));
    historical.onsuccess = () => { for (const key of historical.result) store.delete(key); };
    store.delete(keys.previous);
    store.delete(id);
  });
}
