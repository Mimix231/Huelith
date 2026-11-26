/** Imported/recorded audio media for Music Studio. Projects reference media by ID
 * and source. No PCM is in .huelith. Desktop imports use their original path;
 * recorded and browser-imported files are persisted as immutable Files in IDB.
 */
import type { MusicAudioAsset, MusicProject } from './project';

const DATABASE = 'huelith-music-audio-v1';
const STORE = 'assets';
const MAX_AUDIO_BYTES = 256 * 1024 * 1024; // decoded PCM will be larger; avoid exhausting the WebView
const samples = new Map<string, AudioBuffer>();
const loading = new Map<string,Promise<AudioBuffer>>();
const revisions = new Map<string,number>();
const revisionOf=(id:string)=>revisions.get(id)??0;
const invalidate=(id:string)=>revisions.set(id,revisionOf(id)+1);
export const audioLoaded = (id: string) => samples.has(id);
export const getMusicAudioBuffer = (id: string): AudioBuffer | undefined => samples.get(id);
export const forgetMusicAudioBuffer = (id: string) => { invalidate(id); samples.delete(id); };

function dbOpen(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('Audio asset storage is unavailable (IndexedDB).')); return; }
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Could not open the audio asset library.'));
  });
}
async function cacheFile(id: string, file: File): Promise<void> {
  const db = await dbOpen();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(STORE, 'readwrite');
      transaction.objectStore(STORE).put(file, id);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error('Audio asset write failed.'));
      transaction.onabort = () => reject(transaction.error ?? new Error('Audio asset write was aborted.'));
    });
  } finally { db.close(); }
}
async function cachedFile(id: string): Promise<Blob | null> {
  const db = await dbOpen();
  try {
    return await new Promise<Blob | null>((resolve, reject) => {
      const request = db.transaction(STORE, 'readonly').objectStore(STORE).get(id);
      request.onsuccess = () => resolve(request.result instanceof Blob ? request.result : null);
      request.onerror = () => reject(request.error ?? new Error('Audio asset read failed.'));
    });
  } finally { db.close(); }
}
export async function removeAudioAssetFile(id: string): Promise<void> {
  invalidate(id);samples.delete(id);
  try {
    const db = await dbOpen();
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction(STORE, 'readwrite');
        transaction.objectStore(STORE).delete(id);
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error ?? new Error('Audio delete failed.'));
      });
    } finally { db.close(); }
  } catch { /* A desktop file may have no matching IDB entry. */ }
}
export function waveformPeaks(buffer: Pick<AudioBuffer, 'length'|'numberOfChannels'|'getChannelData'>, points=192): number[] {
  if (!buffer.length || !buffer.numberOfChannels || points < 1 || points > 512) return [];
  const channelCount = Math.min(2, buffer.numberOfChannels);
  const channels = Array.from({length:channelCount},(_,index)=>buffer.getChannelData(index));
  return Array.from({length:points},(_,index)=>{
    const start = Math.floor(index*buffer.length/points);
    const end = Math.min(buffer.length,Math.max(start+1,Math.floor((index+1)*buffer.length/points)));
    const stride = Math.max(1,Math.floor((end-start)/256));
    let peak=0;
    for(let frame=start;frame<end;frame+=stride) for(const channel of channels){
      const value=channel[frame];if(Number.isFinite(value))peak=Math.max(peak,Math.abs(value));
    }
    return Math.max(0,Math.min(1,Math.round(peak*1000)/1000));
  });
}
function safeName(fileName:string):string{return fileName.replace(/[\\/:*?"<>|]/g,'_').slice(0,256)||'Audio.wav';}
export async function importMusicAudioFile(file:File,context:BaseAudioContext,options:{source?:string;recorded?:boolean;id?:string;minDurationSeconds?:number}={}):Promise<MusicAudioAsset>{
  if (!file.size || file.size > MAX_AUDIO_BYTES) throw new Error('Audio files must be between 1 byte and 256 MiB for safe decoding.');
  if (typeof context.decodeAudioData !== 'function') throw new Error('The audio decoder is unavailable.');
  const bytes=await file.arrayBuffer();
  let decoded:AudioBuffer;
  try { decoded=await context.decodeAudioData(bytes); }
  catch { throw new Error('Cannot decode this audio file. Try WAV PCM, MP3, OGG or a supported WebM recording.'); }
  if (!Number.isFinite(decoded.duration) || decoded.duration<=0 || decoded.duration>7200)
    throw new Error('Audio must be shorter than two hours.');
  // Replacing the contents of an existing asset must never invalidate trims of
  // clips that still reference its ID. Validate BEFORE touching IDB or RAM.
  if(options.minDurationSeconds!==undefined &&
    (!Number.isFinite(options.minDurationSeconds) || options.minDurationSeconds < 0 ||
    decoded.duration + .001 < options.minDurationSeconds))
    throw new Error(`The replacement audio is too short: current clips need at least ${options.minDurationSeconds.toFixed(2)} seconds.`);
  const id=options.id??`audio-${crypto.randomUUID()}`;
  const source=options.source??'cache://music-audio';
  // A browser audio asset must be persisted BEFORE the project references it.
  // Otherwise saving the project would create a permanently missing clip.
  if (source.startsWith('cache://')) await cacheFile(id,file);
  const asset:MusicAudioAsset={id,name:safeName(file.name),source,
    durationSeconds:decoded.duration,sampleRate:decoded.sampleRate,channels:decoded.numberOfChannels,
    bytes:file.size,recorded:Boolean(options.recorded),waveform:waveformPeaks(decoded)};
  invalidate(id); // Never let an earlier in-flight file decode overwrite a relink.
  samples.set(id,decoded);
  return asset;
}
export async function importDesktopMusicAudio(context:BaseAudioContext,existing?:MusicAudioAsset,minDurationSeconds=0):Promise<MusicAudioAsset|null>{
  if (typeof window==='undefined' || !('__TAURI_INTERNALS__' in window)) throw new Error('Desktop audio import is unavailable.');
  const {open}=await import('@tauri-apps/plugin-dialog');
  const {readFile}=await import('@tauri-apps/plugin-fs');
  const source=await open({title:'Import Music Studio audio',multiple:false,
    filters:[{name:'Audio',extensions:['wav','mp3','ogg','flac','m4a','webm']} ]});
  if (typeof source!=='string') return null;
  const bytes=await readFile(source);
  return importMusicAudioFile(new File([new Uint8Array(bytes)],source.split(/[\\/]/).pop()||'Audio.wav'),context,{source,id:existing?.id,recorded:existing?.recorded,minDurationSeconds});
}
export async function loadMusicAudioAsset(asset:MusicAudioAsset,context:BaseAudioContext):Promise<AudioBuffer>{
  const already=samples.get(asset.id);if(already)return already;
  const active=loading.get(asset.id);if(active)return active;
  const revision=revisionOf(asset.id);
  const request=(async()=>{
    let bytes:ArrayBuffer;
    if (!asset.source.startsWith('cache://')) {
      if (typeof window==='undefined'||!('__TAURI_INTERNALS__' in window)) throw new Error(`${asset.name} needs relinking on this device.`);
      const {readFile}=await import('@tauri-apps/plugin-fs');
      const data=await readFile(asset.source);
      // Media reads can be hundreds of MiB. Construct one owned buffer rather
      // than copying the Uint8Array twice before passing it to the decoder.
      const owned=new Uint8Array(data.byteLength);
      owned.set(data);
      bytes=owned.buffer;
    } else {
      const stored=await cachedFile(asset.id);
      if(!stored)throw new Error(`${asset.name} is missing from local audio storage. Relink or reimport the file.`);
      bytes=await stored.arrayBuffer();
    }
    const decoded=await context.decodeAudioData(bytes);
    // Relinking or deleting during a pending load must not resurrect stale PCM.
    if(revisionOf(asset.id)!==revision)return samples.get(asset.id)??decoded;
    samples.set(asset.id,decoded);
    return decoded;
  })();
  loading.set(asset.id,request);
  try{return await request;}
  catch(error){
    // The missing/old file may have been relinked while this request was in
    // flight. Use the new decoded sample rather than surfacing a stale error.
    if(revisionOf(asset.id)!==revision){
      const current=samples.get(asset.id);
      if(current)return current;
    }
    throw error;
  }finally{if(loading.get(asset.id)===request)loading.delete(asset.id);}
}
export async function prepareMusicAudioAssets(project:MusicProject,context:BaseAudioContext):Promise<void>{
  const needed=new Set(project.tracks.flatMap(track=>(track.audioClips??[]).map(clip=>clip.assetId)));
  const assets=new Map((project.audioAssets??[]).map(item=>[item.id,item]));
  const pending:MusicAudioAsset[]=[];
  for(const id of needed){
    const asset=assets.get(id);
    if(!asset)throw new Error(`An audio clip references a missing asset (${id}).`);
    if(!samples.has(id))pending.push(asset);
  }
  // Two independent decodes at once strikes a balance between startup speed
  // and memory pressure from multi-hundred-megabyte source files.
  for(let index=0;index<pending.length;index+=2)
    await Promise.all(pending.slice(index,index+2).map(asset=>loadMusicAudioAsset(asset,context)));
}
/** Relink a missing recording/import without changing any clips referencing its ID. */
export async function relinkMusicAudioFile(asset:MusicAudioAsset,file:File,context:BaseAudioContext,minDurationSeconds=0):Promise<MusicAudioAsset>{
  return importMusicAudioFile(file,context,{recorded:asset.recorded,id:asset.id,minDurationSeconds});
}

/** Check a source without decoding it or copying hundreds of MiB into RAM. */
export async function probeMusicAudioAsset(asset: MusicAudioAsset): Promise<boolean> {
  // Verify the backing media, not just an in-memory AudioBuffer that will be
  // lost on restart. A loaded-but-uncached recording is NOT a portable project.
  if (asset.source.startsWith('cache://')) {
    try {
      const db = await dbOpen();
      try {
        return await new Promise<boolean>((resolve, reject) => {
          const req = db.transaction(STORE, 'readonly').objectStore(STORE).getKey(asset.id);
          req.onsuccess = () => resolve(req.result !== undefined);
          req.onerror = () => reject(req.error ?? new Error('Audio cache probe failed.'));
        });
      } finally { db.close(); }
    } catch { return false; }
  }
  if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
    try { const { exists } = await import('@tauri-apps/plugin-fs'); return await exists(asset.source); }
    catch { return false; }
  }
  return false;
}
