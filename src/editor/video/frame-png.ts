/** Export the full-resolution composite at the playhead. */
import {nativePreviewPlan,renderNativeTimelinePng} from './native-frame-renderer';
import type { VideoTimeline } from './timeline';

export type FramePngRequest = {
  timeline: VideoTimeline;
  time: number;
  width: number;
  height: number;
  fps: number;
  projectName: string;
};

function validateFrame(request: FramePngRequest) {
  if (![request.time, request.width, request.height, request.fps].every(Number.isFinite))
    throw Error('Invalid frame time, resolution, or frame rate.');
  if (request.time < 0 || request.fps < 1 || request.width < 1 || request.height < 1)
    throw Error('Frame position, resolution, and frame rate must be positive.');
  if (Math.max(request.width,request.height)>3840 || Math.min(request.width,request.height)>2160 || request.width * request.height > 8_294_400)
    throw Error('This frame is too large to export safely as a PNG.');
}

/** Render the authored scene at full project resolution for the Image Editor.
 * The reference compositor includes effects that require compatibility export. */
async function renderFrameCanvas(request:FramePngRequest,time:number){
  validateFrame(request);
  const [{createVideoRenderContract},{renderBrowserPreviewFrame},{PreviewMediaSources}]=await Promise.all([
    import('./preview-render-contract'),import('./preview-frame-compositor'),import('./preview-media-sources'),
  ]);
  const contract=createVideoRenderContract(request.timeline,request.width,request.height,request.fps);
  const readers=new PreviewMediaSources();
  try{
    return await renderBrowserPreviewFrame(contract,time,readers,false);
  }finally{readers.close();}
}

export async function renderEditableFrame(request:FramePngRequest){
  const time=Math.floor(request.time*request.fps+1e-7)/request.fps;
  const frame=await renderFrameCanvas(request,time);
  return {name:framePngFilename(request.projectName,time,request.fps).replace(/\.png$/,''),
    data:frame.toDataURL('image/png'),width:frame.width,height:frame.height};
}

export function framePngFilename(name: string, time: number, fps: number) {
  const frame = Math.max(0, Math.floor(time * fps + 1e-7));
  const seconds = Math.floor(frame / fps);
  const millis = Math.round((frame % fps) / fps * 1000);
  const stamp = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(value => String(value).padStart(2, '0')).join('-');
  const safe = name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim().replace(/[. ]+$/g, '').slice(0, 72) || 'Huelith';
  return `${safe}-frame-${stamp}-${String(millis).padStart(3, '0')}.png`;
}

export async function renderTimelinePng(request: FramePngRequest): Promise<Uint8Array> {
  validateFrame(request);
  const frameTime = Math.floor(request.time * request.fps + 1e-7) / request.fps;
  try{
    const plan=await nativePreviewPlan(request.timeline,request.width,request.height,request.fps);
    const bytes=await renderNativeTimelinePng(plan,frameTime);
    if(bytes.length<8||![137,80,78,71,13,10,26,10].every((value,index)=>bytes[index]===value))
      throw Error('Native PNG renderer did not produce a PNG image.');
    return bytes;
  }catch(nativeError){
    try{
      // Some authored effects and masks require the compatibility compositor.
      const frame=await renderFrameCanvas(request,frameTime);
      const png=await new Promise<Blob>((resolve,reject)=>frame.toBlob(
        blob=>blob?resolve(blob):reject(Error('Could not encode the playhead frame.')),'image/png'));
      return new Uint8Array(await png.arrayBuffer());
    }catch(error){
      throw Error(`The native renderer could not capture the frame (${String(nativeError)}). The compatibility renderer also failed (${String(error)}).`);
    }
  }
}

/** Returns the saved pathname or null when dismissed. */
export async function saveTimelineFramePng(request: FramePngRequest, nativeDesktop: boolean): Promise<string | null> {
  validateFrame(request);
  const filename = framePngFilename(request.projectName, request.time, request.fps);
  if (nativeDesktop) {
    const { save } = await import('@tauri-apps/plugin-dialog');
    const path = await save({defaultPath: filename, filters: [{name: 'PNG image', extensions: ['png']}]});
    if (!path) return null;
    const bytes = await renderTimelinePng(request);
    const { writeFile } = await import('@tauri-apps/plugin-fs');
    await writeFile(path, bytes); // Native save dialog owns overwrite confirmation.
    return path;
  }
  throw Error('Open the desktop editor to save a PNG frame.');
}
