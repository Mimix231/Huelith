/** Round 20 piano-roll composition toolkit.
 * Pure bounded transforms: every action leaves the source untouched and keeps
 * note IDs stable except newly inserted/copied notes. All beats are pattern-local.
 */
import type { MusicNote, MusicPattern } from './project';

export type MusicScale = 'chromatic' | 'major' | 'natural-minor' | 'major-pentatonic' | 'minor-pentatonic';
export type MusicChord = 'major' | 'minor' | 'diminished' | 'augmented' | 'sus2' | 'sus4' | 'seventh' | 'major7' | 'minor7';
export type ArpeggioDirection = 'up' | 'down' | 'up-down';
export type MusicNoteClipboard = { notes: MusicNote[]; span: number };
export const MUSIC_SCALE_STEPS: Record<MusicScale, readonly number[]> = {
  chromatic: [0,1,2,3,4,5,6,7,8,9,10,11], major: [0,2,4,5,7,9,11],
  'natural-minor': [0,2,3,5,7,8,10], 'major-pentatonic': [0,2,4,7,9], 'minor-pentatonic': [0,3,5,7,10],
};
export const MUSIC_CHORD_INTERVALS: Record<MusicChord, readonly number[]> = {
  major: [0,4,7], minor: [0,3,7], diminished: [0,3,6], augmented: [0,4,8],
  sus2: [0,2,7], sus4: [0,5,7], seventh: [0,4,7,10], major7: [0,4,7,11], minor7: [0,3,7,10],
};
const cap = (n: number, min: number, max: number) => Math.min(max,Math.max(min,n));
const MIN_LENGTH = 1/128;
const validStep = (step: number) => Number.isFinite(step) ? cap(step,MIN_LENGTH,16) : .25;
const validValue = (n: number, fallback: number) => Number.isFinite(n) ? n : fallback;
const roundBeat = (beat: number, step: number) => Math.round(beat/step)*step;
const selected = (ids: readonly string[]) => new Set(ids);

export function snapPitchToScale(pitch: number, tonic: number, scale: MusicScale): number {
  const root=((Math.round(tonic)%12)+12)%12;
  const degrees=MUSIC_SCALE_STEPS[scale];
  if(!degrees)throw Error('Unsupported musical scale');
  const value=cap(Math.round(pitch),0,127);
  for(let delta=0;delta<=12;delta++){
    // Prefer downward when equally distant to avoid unnatural upward jumps.
    for(const candidate of [value-delta,value+delta]){
      if(candidate>=0&&candidate<=127&&degrees.includes(((candidate-root)%12+12)%12))return candidate;
    }
  }
  return value;
}
export function transformSelectedNotes(pattern:MusicPattern, ids:readonly string[],
  operation:(note:MusicNote)=>MusicNote):MusicPattern {
  const set=selected(ids);
  if(!set.size)return pattern;
  return {...pattern,notes:pattern.notes.map(note=>!set.has(note.id)?note:operation({...note}))};
}
export function quantizeSelectedNotes(pattern:MusicPattern,ids:readonly string[],step:number,
  strength=1,quantizeLength=false):MusicPattern {
  const grid=validStep(step),amount=cap(validValue(strength,1),0,1);
  if(amount===0)return pattern;
  return transformSelectedNotes(pattern,ids,note=>{
    const desired=note.beat+(roundBeat(note.beat,grid)-note.beat)*amount;
    const start=cap(Math.round(desired*128)/128,0,Math.max(0,pattern.length-MIN_LENGTH));
    const originalLength=quantizeLength?note.length+(roundBeat(note.length,grid)-note.length)*amount:note.length;
    const roundedLength=quantizeLength?Math.round(originalLength*128)/128:originalLength;
    const length=cap(Math.max(MIN_LENGTH,roundedLength),MIN_LENGTH,Math.max(MIN_LENGTH,pattern.length-start));
    return {...note,beat:start,length};
  });
}
export function transposeSelectedNotes(pattern:MusicPattern,ids:readonly string[],semitones:number):MusicPattern {
  const delta=cap(Math.round(validValue(semitones,0)),-127,127);
  return transformSelectedNotes(pattern,ids,note=>({...note,pitch:cap(note.pitch+delta,0,127)}));
}
export function scaleSelectedNotes(pattern:MusicPattern,ids:readonly string[],tonic:number,scale:MusicScale):MusicPattern {
  return transformSelectedNotes(pattern,ids,note=>({...note,pitch:snapPitchToScale(note.pitch,tonic,scale)}));
}
export function velocitySelectedNotes(pattern:MusicPattern,ids:readonly string[],factor:number):MusicPattern {
  const multiplier=cap(validValue(factor,1),0,4);
  return transformSelectedNotes(pattern,ids,note=>({...note,velocity:Math.round(cap(note.velocity*multiplier,0,1)*127)/127}));
}
export function copySelectedNotes(pattern:MusicPattern,ids:readonly string[]):MusicNoteClipboard {
  const set=selected(ids),notes=pattern.notes.filter(note=>set.has(note.id)).sort((a,b)=>a.beat-b.beat||a.pitch-b.pitch);
  if(!notes.length)return {notes:[],span:0};
  const origin=notes[0].beat;
  return {notes:notes.map(note=>({...note,beat:note.beat-origin})),
    span:Math.max(...notes.map(note=>note.beat+note.length))-origin};
}
export function pasteSelectedNotes(pattern:MusicPattern,clipboard:MusicNoteClipboard,atBeat:number,
  makeId:()=>string):{pattern:MusicPattern;ids:string[]} {
  if(!clipboard.notes.length)return {pattern,ids:[]};
  if(pattern.notes.length+clipboard.notes.length>16_384)throw Error('This pattern has reached the MIDI note limit');
  const origin=cap(validValue(atBeat,0),0,Math.max(0,pattern.length-MIN_LENGTH));
  const shift=cap(origin,0,Math.max(0,pattern.length-MIN_LENGTH-Math.max(0,clipboard.span-MIN_LENGTH)));
  const ids:string[]=[];
  const newNotes=clipboard.notes.map(note=>{
    const beat=cap(shift+note.beat,0,Math.max(0,pattern.length-MIN_LENGTH));
    const id=makeId();ids.push(id);
    return {...note,id,pitch:cap(Math.round(note.pitch),0,127),beat,
      length:cap(note.length,MIN_LENGTH,Math.max(MIN_LENGTH,pattern.length-beat))};
  });
  return {pattern:{...pattern,notes:[...pattern.notes,...newNotes]},ids};
}
export function duplicateSelectedNotes(pattern:MusicPattern,ids:readonly string[],step:number,makeId:()=>string):{pattern:MusicPattern;ids:string[]} {
  const copy=copySelectedNotes(pattern,ids);
  if(!copy.notes.length)return {pattern,ids:[]};
  const last=Math.max(...pattern.notes.filter(note=>ids.includes(note.id)).map(note=>note.beat+note.length));
  return pasteSelectedNotes(pattern,copy,Math.ceil(last/validStep(step))*validStep(step),makeId);
}
export function deleteSelectedNotes(pattern:MusicPattern,ids:readonly string[]):MusicPattern {
  const set=selected(ids);
  return set.size?{...pattern,notes:pattern.notes.filter(note=>!set.has(note.id))}:pattern;
}
export function insertChordNotes(pattern:MusicPattern,rootPitch:number,kind:MusicChord,beat:number,length:number,
  velocity:number,makeId:()=>string):{pattern:MusicPattern;ids:string[]} {
  const intervals=MUSIC_CHORD_INTERVALS[kind];if(!intervals)throw Error('Unsupported chord');
  if(pattern.notes.length+intervals.length>16_384)throw Error('This pattern has reached the MIDI note limit');
  const at=cap(validValue(beat,0),0,Math.max(0,pattern.length-MIN_LENGTH));
  const duration=cap(validValue(length,1),MIN_LENGTH,Math.max(MIN_LENGTH,pattern.length-at));
  const ids:string[]=[];
  const notes=intervals.map(interval=>{
    const id=makeId();ids.push(id);
    return {id,pitch:cap(Math.round(rootPitch)+interval,0,127),beat:at,length:duration,velocity:cap(velocity,0,1)};
  });
  return {pattern:{...pattern,notes:[...pattern.notes,...notes]},ids};
}
export function arpeggiateSelectedNotes(pattern:MusicPattern,ids:readonly string[],step:number,gate:number,
  cycles:number,direction:ArpeggioDirection,makeId:()=>string):{pattern:MusicPattern;ids:string[]} {
  const set=selected(ids),source=pattern.notes.filter(note=>set.has(note.id)).sort((a,b)=>a.pitch-b.pitch);
  if(!source.length)return {pattern,ids:[]};
  const grid=validStep(step),duration=grid*cap(validValue(gate,.8),.1,1),times=cap(Math.round(validValue(cycles,1)),1,32);
  const pitches=direction==='down'?[...source].reverse():direction==='up-down'&&source.length>2?
    [...source,...source.slice(1,-1).reverse()]:source;
  const start=Math.min(...source.map(note=>note.beat));
  const out:MusicNote[]=[],created:string[]=[];
  for(let cycle=0;cycle<times;cycle++)for(let i=0;i<pitches.length;i++){
    const beat=start+(cycle*pitches.length+i)*grid;
    if(beat+MIN_LENGTH>pattern.length)break;
    const src=pitches[i],id=makeId();created.push(id);
    out.push({...src,id,beat,length:cap(duration,MIN_LENGTH,pattern.length-beat)});
  }
  if(pattern.notes.length+out.length>16_384)throw Error('This pattern has reached the MIDI note limit');
  return {pattern:{...pattern,notes:[...pattern.notes,...out]},ids:created};
}
export function moveSelectedNotes(pattern:MusicPattern,ids:readonly string[],origin:ReadonlyMap<string,MusicNote>,
  deltaBeat:number,deltaPitch:number,snap:number):MusicPattern {
  const set=selected(ids),group=pattern.notes.filter(note=>set.has(note.id));
  if(!group.length)return pattern;
  const sources=group.map(note=>origin.get(note.id)??note);
  const earliest=Math.min(...sources.map(note=>note.beat));
  const last=Math.max(...sources.map(note=>note.beat+note.length));
  const lowest=Math.min(...sources.map(note=>note.pitch));
  const highest=Math.max(...sources.map(note=>note.pitch));
  const grid=validStep(snap);
  const beats=cap(Math.round(deltaBeat/grid)*grid,-earliest,pattern.length-last);
  const semitones=cap(Math.round(deltaPitch),-lowest,127-highest);
  return transformSelectedNotes(pattern,ids,note=>{
    const base=origin.get(note.id)??note;
    return {...note,beat:base.beat+beats,pitch:base.pitch+semitones};
  });
}
