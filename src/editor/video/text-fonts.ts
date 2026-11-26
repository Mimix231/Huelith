import { ensureFontStyle, fontLoadError } from '../fonts';
import type {VideoScene, VideoTimeline} from './timeline';

/** The selected font is part of a project's rendering inputs, like media.
 * Load it before exporting or capturing a frame to prevent fallback rasterization.
 */
export function collectVideoFontFaces(timeline: VideoTimeline): Array<{family:string; weight:number; italic:boolean}> {
  const keys = new Set<string>();
  const result: Array<{family:string; weight:number; italic:boolean}> = [];
  const walk=(scene:VideoScene,depth:number)=>{
    if (depth>6) return;
    for(const clip of scene.clips){
      if(clip.title){
        const family=clip.textStyle?.fontFamily??'Segoe UI';
        const weight=clip.textStyle?.fontWeight??700;
        const italic=!!clip.textStyle?.italic;
        const key=`${family.toLocaleLowerCase()}|${weight}|${italic}`;
        if(!keys.has(key)){keys.add(key);result.push({family,weight,italic});}
      }
      if(clip.compound)walk(clip.compound,depth+1);
    }
  };
  walk(timeline,0);
  return result;
}

export async function preloadVideoFonts(timeline:VideoTimeline,strict=false):Promise<void>{
  const faces=collectVideoFontFaces(timeline);
  const loaded=await Promise.all(faces.map(face=>ensureFontStyle(face.family,face.weight,face.italic)));
  if(strict){
    const missing=faces.filter((_,index)=>!loaded[index]);
    if(missing.length)throw Error('Cannot render the requested installed font(s): '+missing.map(face=>
      `${face.family} (${fontLoadError(face.family,face.weight,face.italic)??'not available'})`).join('; '));
  }
}
