/** AudioContext-driven MIDI scheduler. Schedule ahead of time instead of relying
 * on React's requestAnimationFrame timing for actual note onset.
 */
import type { MusicProject, MusicTrack } from './project';
import { projectLengthBeats } from './project';
import { SoundFontEngine } from './soundfont-engine';
import type { MusicSamplePlayer } from './sample-player';

export interface MidiEvent {
  id: string; track: MusicTrack; absoluteBeat: number; endBeat: number; pitch: number; velocity: number;
}
export function midiEvents(project: MusicProject): MidiEvent[] {
  const soloed = project.tracks.some(t => t.solo);
  return project.tracks.filter(t => !t.mute && (!soloed || t.solo)).flatMap(track =>
    track.patterns.flatMap(pattern => pattern.notes.map(note => ({
      id: `${track.id}:${pattern.id}:${note.id}`, track,
      absoluteBeat: pattern.start + note.beat, endBeat: pattern.start + note.beat + note.length,
      pitch: note.pitch, velocity: note.velocity,
    }))));
}
export function playbackBeat(project: MusicProject, startBeat: number, elapsedSeconds: number): number {
  const beat = Math.max(0, startBeat + elapsedSeconds * project.bpm / 60);
  if (!project.loop.enabled || beat < project.loop.end) return beat;
  const span = project.loop.end - project.loop.start;
  if (span <= 0) return beat;
  return project.loop.start + ((beat - project.loop.end) % span);
}

export class MusicTransport {
  private timer: ReturnType<typeof setInterval> | null = null;
  private originTime = 0;
  private originBeat = 0;
  private cursorTime = 0;
  private running = false;
  private project: MusicProject;
  private events: MidiEvent[] = [];
  private readonly lookahead = 0.18;
  private readonly intervalMs = 25;
  private readonly onEnd?: () => void;
  private readonly engine: SoundFontEngine;
  private readonly samples?:MusicSamplePlayer;

  constructor(engine: SoundFontEngine, project: MusicProject, onEnd?: () => void, samples?:MusicSamplePlayer) {
    this.engine = engine;
    this.samples=samples;
    this.project = project;
    this.events = midiEvents(project);
    this.onEnd = onEnd;
  }
  get isPlaying() { return this.running; }
  get positionBeat(): number {
    if (!this.running) return this.originBeat;
    return playbackBeat(this.project, this.originBeat, Math.max(0, this.engine.context.currentTime - this.originTime));
  }
  setProject(next: MusicProject) {
    const position = this.positionBeat;
    const wasRunning = this.running;
    this.pause();
    this.project = next;
    this.events = midiEvents(next);
    this.originBeat = position;
    if (wasRunning) this.play(position);
  }
  /** Faders/FX edits should NOT flatten every MIDI note on every pointer move.
   * Muting/soloing is the only mix control that changes note scheduling.
   * Structural changes use setProject() instead.
   */
  updateMixControls(next: MusicProject) {
    const changedScheduling = this.project.tracks.length !== next.tracks.length ||
      this.project.tracks.some((track,index) => {
        const other = next.tracks[index];
        return track.id !== other.id || track.mute !== other.mute || track.solo !== other.solo ||
          track.patterns !== other.patterns || track.soundfont !== other.soundfont ||
          track.bank !== other.bank || track.preset !== other.preset;
      });
    this.project = next;
    if (changedScheduling) this.events = midiEvents(next);
  }
  play(beat = this.originBeat) {
    this.pause();
    this.originBeat = Math.max(0, beat);
    this.originTime = this.engine.context.currentTime + 0.03;
    this.cursorTime = this.originTime;
    this.running = true;
    this.schedule();
    this.timer = setInterval(() => this.schedule(), this.intervalMs);
  }
  pause() {
    if (this.running) this.originBeat = this.positionBeat;
    this.running = false;
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    this.engine.stopAll();
    this.samples?.stopAll();
  }
  stop() { this.pause(); this.originBeat = 0; }
  seek(beat: number) {
    const wasRunning = this.running;
    this.pause();
    this.originBeat = Math.max(0, beat);
    if (wasRunning) this.play(this.originBeat);
  }
  dispose() { this.pause(); }

  private schedule() {
    if (!this.running) return;
    const now = this.engine.context.currentTime;
    const horizon = now + this.lookahead;
    const p = this.project;
    const bps = p.bpm / 60;
    const projectEnd = projectLengthBeats(p);
    // The first scheduled window includes events exactly at beat 0.
    let guard = 0;
    while (this.cursorTime < horizon - 1e-6 && ++guard < 32) {
      const cursor = this.cursorTime;
      const fromBeat = playbackBeat(p, this.originBeat, cursor - this.originTime);
      if (!p.loop.enabled && fromBeat >= projectEnd) break;
      const nextBoundary = p.loop.enabled ? p.loop.end : projectEnd;
      const maxDuration = Math.max(0, (nextBoundary - fromBeat) / bps);
      if (maxDuration < 1e-8) { this.cursorTime += 0.0001; continue; }
      const until = Math.min(horizon, cursor + maxDuration);
      const toBeat = fromBeat + (until - cursor) * bps;
      const restart = Math.abs(cursor - this.originTime) < 1e-5 || (p.loop.enabled && Math.abs(fromBeat - p.loop.start) < 1e-5);
      this.samples?.scheduleRange(p,fromBeat,toBeat,cursor,restart);
      for (const event of this.events) {
        // Start notes on this beat, or resume an already-held note after seek / loop restart.
        const onBeat = event.absoluteBeat;
        const continued = restart && onBeat < fromBeat && event.endBeat > fromBeat;
        if (!continued && !(onBeat >= fromBeat - 1e-6 && onBeat < toBeat - 1e-6)) continue;
        const effectiveEnd = p.loop.enabled ? Math.min(event.endBeat, p.loop.end) : event.endBeat;
        if (effectiveEnd <= fromBeat) continue;
        const offsetBeats = continued ? fromBeat - onBeat : 0;
        const when = cursor + Math.max(0, onBeat - fromBeat) / bps;
        this.engine.playNote(event.track, event.pitch, event.velocity, when,
          (effectiveEnd - onBeat) / bps, offsetBeats / bps);
      }
      this.cursorTime = until;
    }
    if (!p.loop.enabled && playbackBeat(p, this.originBeat, now - this.originTime) >= projectEnd) {
      this.stop();
      this.onEnd?.();
    }
  }
}
