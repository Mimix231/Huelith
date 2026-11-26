/** Pure, bounded MIDI editing operations. Beats are local to the pattern. */
import type { MusicNote, MusicPattern } from './project';

export type NoteEdit = 'move' | 'resize-start' | 'resize-end' | 'velocity';
export type NoteDragSnapshot = { beat: number; length: number; pitch: number; velocity: number };
export const snapBeat = (beat: number, snap: number) => Math.max(0, Math.round(beat / Math.max(1 / 128, snap)) * Math.max(1 / 128, snap));
export const clampVelocity = (velocity: number) => Math.max(0.01, Math.min(1, Math.round(velocity * 127) / 127));
const clamp = (number: number, min: number, max: number) => Math.max(min, Math.min(max, number));

export function editMusicNote(note: MusicNote, edit: NoteEdit, origin: NoteDragSnapshot, deltaBeats: number, deltaPitch: number, deltaVelocity: number, patternLength: number, snap: number): MusicNote {
  const step = Math.max(1 / 128, snap);
  if (edit === 'velocity') return { ...note, velocity: clampVelocity(origin.velocity + deltaVelocity) };
  if (edit === 'move') {
    return { ...note, beat: clamp(snapBeat(origin.beat + deltaBeats, step), 0, Math.max(0, patternLength - origin.length)), pitch: clamp(origin.pitch + Math.round(deltaPitch), 0, 127) };
  }
  if (edit === 'resize-end') {
    const end = clamp(snapBeat(origin.beat + origin.length + deltaBeats, step), origin.beat + step, patternLength);
    return { ...note, length: Math.max(step, end - origin.beat) };
  }
  const newStart = clamp(snapBeat(origin.beat + deltaBeats, step), 0, origin.beat + origin.length - step);
  return { ...note, beat: newStart, length: origin.length + origin.beat - newStart };
}
export function replaceNote(pattern: MusicPattern, note: MusicNote): MusicPattern {
  return { ...pattern, notes: pattern.notes.map(existing => existing.id === note.id ? note : existing) };
}
export function deleteNote(pattern: MusicPattern, noteId: string): MusicPattern {
  return { ...pattern, notes: pattern.notes.filter(note => note.id !== noteId) };
}
export function duplicateNote(pattern: MusicPattern, noteId: string, makeId: () => string, snap: number): MusicPattern {
  const original = pattern.notes.find(note => note.id === noteId);
  if (!original) return pattern;
  const beat = clamp(snapBeat(original.beat + original.length, snap), 0, Math.max(0, pattern.length - original.length));
  return { ...pattern, notes: [...pattern.notes, { ...original, id: makeId(), beat }] };
}
export function toggleDrumStep(pattern: MusicPattern, pitch: number, beat: number, snap: number, makeId: () => string): MusicPattern {
  const step = Math.min(pattern.length,Math.max(1 / 128, snap)), position = clamp(snapBeat(beat, step), 0, Math.max(0, pattern.length - step));
  const existing = pattern.notes.find(note => note.pitch === pitch && Math.abs(note.beat - position) < 1e-6);
  return existing ? deleteNote(pattern, existing.id) : { ...pattern, notes: [...pattern.notes, { id: makeId(), pitch, beat: position, length: step, velocity: 0.85 }] };
}
