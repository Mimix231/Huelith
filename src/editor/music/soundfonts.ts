/** SoundFont asset loading for Tauri and browsers. A music project stores a
 * source reference, never megabytes of PCM. Browser imports are cached in
 * IndexedDB; desktop imports retain their file path and also cache bytes.
 */
import type { MusicPresetRef, MusicSoundFontLibrary } from './project';
import { parseSoundFont, type Sf2Bank } from './sf2';

const STORE_DB = 'huelith-soundfonts-v1';
const STORE_TABLE = 'banks';
const activeBanks = new Map<string, Sf2Bank>();
export interface ImportedSoundFont { library: MusicSoundFontLibrary; bank: Sf2Bank; cached: boolean }
export const isSoundFontAvailable = (id: string) => activeBanks.has(id);
export const getSoundFontBank = (id: string) => activeBanks.get(id);
export const getLoadedSoundFontIds = () => Array.from(activeBanks.keys());
export const forgetSoundFontBank = (id: string) => activeBanks.delete(id);

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB is unavailable')); return; }
    const request = indexedDB.open(STORE_DB, 1);
    request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains(STORE_TABLE)) request.result.createObjectStore(STORE_TABLE); };
    request.onerror = () => reject(request.error ?? new Error('Cannot open SoundFont cache'));
    request.onsuccess = () => resolve(request.result);
  });
}
async function cacheBytes(id: string, bytes: Uint8Array, file?: File) {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_TABLE, 'readwrite');
      // Files are immutable and IndexedDB stores them without our own huge extra copy.
      // Desktop paths remain the authoritative source when quota is unavailable.
      tx.objectStore(STORE_TABLE).put(file ?? bytes, id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('SoundFont cache write failed'));
      tx.onabort = () => reject(tx.error ?? new Error('SoundFont cache write aborted'));
    });
  } finally { db.close(); }
}
async function getCachedBytes(id: string): Promise<Uint8Array | null> {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_TABLE, 'readonly');
      const request = tx.objectStore(STORE_TABLE).get(id);
      request.onsuccess = () => {
        const value: unknown = request.result;
        if (value instanceof Blob) { void value.arrayBuffer().then(buffer => resolve(new Uint8Array(buffer)), reject); return; }
        resolve(value instanceof ArrayBuffer ? new Uint8Array(value) : value instanceof Uint8Array ? value : null);
      };
      request.onerror = () => reject(request.error ?? new Error('Cannot read SoundFont cache'));
    });
  } finally { db.close(); }
}
export async function removeCachedSoundFont(id: string) {
  activeBanks.delete(id);
  try {
    const db = await openDb();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_TABLE, 'readwrite');
        tx.objectStore(STORE_TABLE).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('Cache removal failed'));
      });
    } finally { db.close(); }
  } catch { /* unavailable or private browser storage */ }
}
const isDesktop = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

function libraryFromParsed(id: string, name: string, source: string, bytes: Uint8Array, parsed: Sf2Bank): MusicSoundFontLibrary {
  const presets: MusicPresetRef[] = parsed.presets.map(p => ({ bank: p.bank, preset: p.preset, name: p.name || `Preset ${p.preset}` }));
  return {
    id,
    name,
    subtitle: `SF2 · ${(bytes.byteLength / 1024 / 1024).toFixed(1)} MB · ${presets.length} presets`,
    source,
    imported: true,
    presetCount: presets.length,
    presets,
  };
}
async function buildLibrary(name: string, source: string, bytes: Uint8Array, id = `sf2-${crypto.randomUUID()}`, file?: File): Promise<ImportedSoundFont> {
  if (!name.toLowerCase().endsWith('.sf2')) throw new Error('Import an uncompressed .sf2 SoundFont file (.sfz and .sf3 are not supported)');
  if (bytes.byteLength < 64) throw new Error('SoundFont is too small to contain SF2 data');
  const bank = parseSoundFont(bytes);
  if (!bank.presets.length) throw new Error('SoundFont has no playable presets');
  const library = libraryFromParsed(id, name, source, bytes, bank);
  activeBanks.set(id, bank);
  let cached = false;
  // Large desktop banks have an authoritative filesystem path, so do not
  // duplicate gigabytes into IndexedDB. Browser imports use the immutable File
  // object, which avoids creating another full-sized Uint8Array before storage.
  if (file || bytes.byteLength <= 128 * 1024 * 1024) {
    try { await cacheBytes(id, bytes, file); cached = true; }
    catch { /* insufficient storage quota; bank remains usable in this session */ }
  }
  return { library, bank, cached };
}
export async function importSoundFontFile(file: File, existing?: MusicSoundFontLibrary): Promise<ImportedSoundFont> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  return buildLibrary(file.name, `cache://soundfont`, bytes, existing?.id, file);
}
export async function importDesktopSoundFont(existing?: MusicSoundFontLibrary): Promise<ImportedSoundFont | null> {
  if (!isDesktop()) throw new Error('Desktop import is not available in the browser');
  const { open } = await import('@tauri-apps/plugin-dialog');
  const { readFile } = await import('@tauri-apps/plugin-fs');
  const path = await open({ title: 'Import SoundFont (.sf2)', multiple: false, filters: [{ name: 'SoundFont 2', extensions: ['sf2'] }] });
  if (typeof path !== 'string') return null;
  const bytes = await readFile(path);
  return buildLibrary(path.split(/[\\/]/).at(-1) ?? 'Instrument.sf2', path, bytes, existing?.id);
}
export async function restoreSoundFontLibrary(library: MusicSoundFontLibrary): Promise<Sf2Bank | null> {
  const loaded = activeBanks.get(library.id);
  if (loaded) return loaded;
  if (!library.imported) return null;
  let bytes: Uint8Array | null = null;
  try { bytes = await getCachedBytes(library.id); } catch { /* no browser cache */ }
  if (!bytes && isDesktop() && !library.source.startsWith('cache://') && !library.source.startsWith('bundled://')) {
    try {
      const { readFile } = await import('@tauri-apps/plugin-fs');
      bytes = await readFile(library.source);
    } catch { /* moved or inaccessible file, let caller show relink request */ }
  }
  if (!bytes) return null;
  try {
    const bank = parseSoundFont(bytes);
    activeBanks.set(library.id, bank);
    return bank;
  } catch { return null; }
}

/** A cheap availability probe used by Project Health: do not parse a huge SF2. */
export async function probeSoundFontLibrary(library: MusicSoundFontLibrary): Promise<boolean> {
  // An SF2 loaded in RAM is not sufficient for a saved project: make sure a
  // cached bank or its authoritative desktop file survives application exit.
  try {
    const db=await openDb();
    try {
      const present=await new Promise<boolean>((resolve,reject)=>{
        const request=db.transaction(STORE_TABLE,'readonly').objectStore(STORE_TABLE).getKey(library.id);
        request.onsuccess=()=>resolve(request.result!==undefined);
        request.onerror=()=>reject(request.error??new Error('SoundFont cache probe failed'));
      });
      if(present)return true;
    }finally{db.close();}
  }catch{/* File-based banks may still be available on disk. */}
  if(isDesktop()&&!library.source.startsWith('cache://')&&!library.source.startsWith('bundled://')){
    try{const {exists}=await import('@tauri-apps/plugin-fs');return await exists(library.source);}
    catch{return false;}
  }
  return false;
}
