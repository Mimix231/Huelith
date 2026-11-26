import type { MediaKind, VideoAsset } from './timeline';
import { isNativeMediaDesktop,probeNativeMedia } from './native-media';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import {libraryMediaUrl} from './library';
import {loadRasterMedia,GifSource} from './raster-media';

const paths = new Map<string,string>();
const sourcePaths = new Map<string,string>();
const browserFiles = new Map<string,File>();

export function classifyMedia(name:string):MediaKind|null {
  const ext=name.toLowerCase().split('.').pop();
  if (['mp4','mov','m4v','webm','wmv','avi','mkv'].includes(ext??'')) return 'video';
  if (['mp3','wav','m4a','aac','ogg','flac'].includes(ext??'')) return 'audio';
  if (['png','jpg','jpeg','webp','bmp','gif','tga'].includes(ext??'')) return 'image';
  return null;
}
export function registerBrowserFile(assetId:string,file:File):void { browserFiles.set(assetId,file); }

/** Only music-to-video WAV handoffs use this persistent browser media store.
 * Keep File/Blob objects in IndexedDB rather than base64 strings in .huelith.
 */
const SOUNDTRACK_DB = 'huelith-linked-soundtracks-v1';
const SOUNDTRACK_TABLE = 'audio';
function openSoundtrackDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB is unavailable')); return; }
    const request = indexedDB.open(SOUNDTRACK_DB, 1);
    request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains(SOUNDTRACK_TABLE)) request.result.createObjectStore(SOUNDTRACK_TABLE); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Soundtrack storage unavailable'));
  });
}
export async function persistLinkedSoundtrack(assetId: string, file: File): Promise<boolean> {
  registerBrowserFile(assetId, file);
  try {
    const db = await openSoundtrackDb();
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction(SOUNDTRACK_TABLE, 'readwrite');
        transaction.objectStore(SOUNDTRACK_TABLE).put(file, assetId);
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error ?? new Error('Soundtrack cache write failed'));
        transaction.onabort = () => reject(transaction.error ?? new Error('Soundtrack cache write aborted'));
      });
      return true;
    } finally { db.close(); }
  } catch { return false; }
}
async function cachedLinkedSoundtrack(assetId: string): Promise<File | null> {
  try {
    const db = await openSoundtrackDb();
    try {
      return await new Promise<File | null>((resolve, reject) => {
        const request = db.transaction(SOUNDTRACK_TABLE, 'readonly').objectStore(SOUNDTRACK_TABLE).get(assetId);
        request.onsuccess = () => {
          const value: unknown = request.result;
          resolve(value instanceof File ? value : value instanceof Blob ? new File([value], `${assetId}.wav`, { type: 'audio/wav' }) : null);
        };
        request.onerror = () => reject(request.error ?? new Error('Soundtrack cache read failed'));
      });
    } finally { db.close(); }
  } catch { return null; }
}

function mimeOf(name:string,kind:MediaKind):string {
  const ext=name.toLowerCase().split('.').pop();
  return ({mp4:'video/mp4',m4v:'video/mp4',mov:'video/quicktime',webm:'video/webm',
    wav:'audio/wav',mp3:'audio/mpeg',m4a:'audio/mp4',aac:'audio/aac',ogg:'audio/ogg',flac:'audio/flac',
    png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',bmp:'image/bmp',gif:'image/gif'} as Record<string,string>)[ext??'']
    ?? (kind==='video'?'video/mp4':kind==='audio'?'audio/mpeg':'image/png');
}
/** Browser-backed media URLs are session-local. Native projects persist paths and reload on open. */
export async function mediaUrl(asset:VideoAsset):Promise<string> {
  if(asset.libraryId)return libraryMediaUrl(asset.libraryId);
  const identity=`${asset.path}:${asset.revision??0}`;
  const existing=paths.get(asset.id);if(existing&&sourcePaths.get(asset.id)===identity)return existing;
  if(existing)forgetMediaUrl(asset.id);
  let blob:Blob;
  const browserFile=browserFiles.get(asset.id) ?? (asset.path.startsWith('browser:') ? await cachedLinkedSoundtrack(asset.id) : null);
  if(browserFile) { blob=browserFile; browserFiles.set(asset.id, browserFile); }
  else {
    if (!isNativeMediaDesktop() || asset.path.startsWith('browser:')) throw Error(`Re-import ${asset.name} to use it in this session.`);
    const canonical=await invoke<string>('media_authorize_source',{path:asset.path});
    const url=`${convertFileSrc(canonical)}?revision=${asset.revision??0}`;paths.set(asset.id,url);sourcePaths.set(asset.id,identity);return url;
  }
  const url=URL.createObjectURL(blob.type?blob:new Blob([blob],{type:mimeOf(asset.name,asset.kind)}));
  paths.set(asset.id,url);sourcePaths.set(asset.id,identity);return url;
}
export async function mediaMetadata(url:string,kind:MediaKind,name='',nativePath?:string):Promise<{duration:number;width?:number;height?:number;animated?:boolean;animationDuration?:number}> {
  if(kind==='video'){
    // No WebView video decoder is used for imports or metadata probing.
    if(!nativePath||!isNativeMediaDesktop())throw Error('Video metadata requires a local native Windows media source.');
    const native=await probeNativeMedia(nativePath);
    const duration=(native.duration100ns??0)/10_000_000;
    if(!Number.isFinite(duration)||duration<=0||!native.width||!native.height)
      throw Error('Media Foundation could not determine the video duration and dimensions.');
    return {duration,width:native.width,height:native.height};
  }
  if(kind==='image'){
    const raster=await loadRasterMedia(url,name);
    if(raster)return {duration:5,width:raster.width,height:raster.height,animated:raster instanceof GifSource,animationDuration:raster instanceof GifSource?raster.duration:undefined};
  }
  if (kind==='image') return new Promise((resolve,reject)=>{
    const image=new Image();image.onload=()=>resolve({duration:5,width:image.naturalWidth,height:image.naturalHeight});
    image.onerror=()=>reject(Error('Cannot decode this image'));image.src=url;
  });
  return new Promise((resolve,reject)=>{
    const element=document.createElement('audio');
    let finished=false;
    const done=(err?:Error)=>{if(finished)return;finished=true;clearTimeout(timer);
      const metadata={duration:Number.isFinite(element.duration)?element.duration:0,
        width:undefined,height:undefined};
      element.removeAttribute('src');element.load();if(err)reject(err);else resolve(metadata);};
    element.preload='metadata';element.onloadedmetadata=()=>done();element.onerror=()=>done(Error('This media metadata could not be read.'));
    const timer=setTimeout(()=>done(Error('Timed out reading media metadata')),15000);element.src=url;
  });
}
export function forgetMediaUrl(id:string):void {const url=paths.get(id);if(url?.startsWith('blob:'))URL.revokeObjectURL(url);paths.delete(id);sourcePaths.delete(id);browserFiles.delete(id);}
export function clearMediaUrls():void { for(const id of [...paths.keys()])forgetMediaUrl(id);browserFiles.clear(); }
