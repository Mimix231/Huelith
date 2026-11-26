import {MAX_VIDEO_TRACKS,type VideoTrack,type VideoTimeline} from './timeline';

export function moveVideoTrack(timeline:VideoTimeline,id:string,to:number):VideoTimeline {
  const from=timeline.tracks.findIndex(track=>track.id===id);
  if(from<0||timeline.tracks[from].locked||to<0||to>=timeline.tracks.length||from===to)return timeline;
  const tracks=[...timeline.tracks];
  const [track]=tracks.splice(from,1);
  tracks.splice(to,0,track);
  return {...timeline,tracks};
}

export function updateVideoTrack(timeline:VideoTimeline,id:string,values:Partial<Pick<VideoTrack,'height'|'collapsed'|'color'|'name'|'audioStem'>>):VideoTimeline {
  const track=timeline.tracks.find(track=>track.id===id);
  if(!track||track.locked)return timeline;
  return {...timeline,tracks:timeline.tracks.map(row=>row===track?{...row,...values}:row)};
}

export function duplicateVideoTrack(timeline:VideoTimeline,id:string):VideoTimeline {
  const index=timeline.tracks.findIndex(track=>track.id===id);
  if(index<0||timeline.tracks.length>=MAX_VIDEO_TRACKS)return timeline;
  const source=timeline.tracks[index];
  const originalClips=timeline.clips.filter(clip=>clip.trackId===id);
  if(timeline.clips.length+originalClips.length>4096)throw Error('There are too many clips to duplicate this track.');
  const copy:VideoTrack={...source,id:crypto.randomUUID(),name:`${source.name.slice(0,56)} copy`,locked:false,audioSolo:false};
  const groups=new Map<string,string>();
  const ids=new Map(originalClips.map(clip=>[clip.id,crypto.randomUUID()]));
  const clips=originalClips.map(clip=>{
    let groupId=clip.groupId?groups.get(clip.groupId):undefined;
    if(clip.groupId&&!groupId){groupId=crypto.randomUUID();groups.set(clip.groupId,groupId);}
    const previous=clip.audioCrossfadeIn&&ids.get(clip.audioCrossfadeIn.previous);
    return {...clip,id:ids.get(clip.id)!,trackId:copy.id,linkId:undefined,groupId,
      audioCrossfadeIn:previous?{...clip.audioCrossfadeIn!,previous}:undefined};
  });
  const tracks=[...timeline.tracks];tracks.splice(index,0,copy);
  return {...timeline,tracks,clips:[...timeline.clips,...clips]};
}

/** Track removal is one timeline transaction and can be undone with its clips. */
export function deleteVideoTrack(timeline:VideoTimeline,id:string):VideoTimeline {
  const track=timeline.tracks.find(track=>track.id===id);
  if(!track||track.locked)return timeline;
  const removedLinks=new Set(timeline.clips.filter(clip=>clip.trackId===id).map(clip=>clip.linkId));
  const clips=timeline.clips.filter(clip=>clip.trackId!==id);
  const retainedLinks=new Map<string,number>();
  for(const clip of clips)if(clip.linkId)retainedLinks.set(clip.linkId,(retainedLinks.get(clip.linkId)??0)+1);
  return {...timeline,tracks:timeline.tracks.filter(track=>track.id!==id).map(row=>
    row.ducking?.triggerTrackId===id?{...row,ducking:undefined}:row),clips:clips.map(clip=>
    clip.linkId&&removedLinks.has(clip.linkId)&&retainedLinks.get(clip.linkId)===1?{...clip,linkId:undefined}:clip)};
}
