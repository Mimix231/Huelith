/** Web Audio SF2 sample playback. No oscillator substitution is used for loaded
 * SoundFont presets. The engine creates AudioBufferSource voices from the bank's
 * actual PCM, obeys key/velocity zones, loop points, tuning, ADSR and pan.
 */
import type { MusicTrack } from './project';
import type { Sf2Bank, Sf2Region } from './sf2';

interface Voice { source: AudioBufferSourceNode; gain: GainNode; key: string; endAt: number; exclusiveClass: number; trackId: string }
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));
const MAX_BUFFER_SAMPLES = 24_000_000; // ~96 MiB float PCM cached per engine
const MAX_VOICES = 96;

export class SoundFontEngine {
  private banks = new Map<string, Sf2Bank>();
  private sampleBuffers = new Map<string, AudioBuffer>();
  private sampleCount = 0;
  private voices = new Set<Voice>();
  private readonly master: GainNode;
  private readonly destinationForTrack?: (trackId: string) => AudioNode | null;
  private readonly maxVoices: number;
  readonly context: BaseAudioContext;
  lastPlaybackError: string | null = null;

  constructor(context: BaseAudioContext, destinationForTrack?: (trackId: string) => AudioNode | null, maxVoices = MAX_VOICES) {
    this.context = context;
    this.destinationForTrack = destinationForTrack;
    this.maxVoices = maxVoices;
    this.master = context.createGain();
    this.master.gain.value = 0.82;
    this.master.connect(context.destination);
  }
  registerBank(id: string, bank: Sf2Bank) {
    this.banks.set(id, bank);
    for (const key of this.sampleBuffers.keys()) {
      if (key.startsWith(`${id}/`)) {
        this.sampleCount -= this.sampleBuffers.get(key)!.length * this.sampleBuffers.get(key)!.numberOfChannels;
        this.sampleBuffers.delete(key);
      }
    }
  }
  unregisterBank(id: string) {
    this.banks.delete(id);
    for (const key of this.sampleBuffers.keys()) {
      if (key.startsWith(`${id}/`)) {
        this.sampleCount -= this.sampleBuffers.get(key)!.length * this.sampleBuffers.get(key)!.numberOfChannels;
        this.sampleBuffers.delete(key);
      }
    }
  }
  hasBank(id: string | undefined): boolean { return !!id && this.banks.has(id); }
  loadedBankIds(): string[] { return Array.from(this.banks.keys()); }

  private getSampleBuffer(bankId: string, bank: Sf2Bank, region: Sf2Region): AudioBuffer {
    const sample = region.sample;
    const sampleType = sample.sampleType & 0x7fff;
    const linkedSample = sampleType === 2 || sampleType === 4 ? bank.samples[sample.sampleLink] : undefined;
    const linkedType = linkedSample ? (linkedSample.sampleType & 0x7fff) : 0;
    const paired = !!linkedSample && ((sampleType === 2 && linkedType === 4) || (sampleType === 4 && linkedType === 2))
      && linkedSample.end - linkedSample.start === sample.end - sample.start;
    const startOffset = region.start - sample.start;
    const endOffset = region.end - sample.start;
    const key = `${bankId}/${region.sampleIndex}/${region.start}/${region.end}/${paired ? sample.sampleLink : 'mono'}`;
    const found = this.sampleBuffers.get(key);
    if (found) { this.sampleBuffers.delete(key); this.sampleBuffers.set(key, found); return found; }
    const size = endOffset - startOffset;
    const channels = paired ? 2 : 1;
    if (size <= 0 || size * channels > MAX_BUFFER_SAMPLES) throw new Error('SF2 region sample exceeds supported limits');
    const buffer = this.context.createBuffer(channels, size, sample.sampleRate);
    buffer.getChannelData(paired && sampleType === 2 ? 1 : 0)
      .set(bank.samplePcm(region.sampleIndex).subarray(startOffset, endOffset));
    if (paired) {
      const linkedId = sample.sampleLink;
      buffer.getChannelData(sampleType === 2 ? 0 : 1)
        .set(bank.samplePcm(linkedId).subarray(startOffset, endOffset));
    }
    // Bound AudioBuffer allocations. Already scheduled sources retain references.
    while (this.sampleCount + size * channels > MAX_BUFFER_SAMPLES && this.sampleBuffers.size) {
      const oldest = this.sampleBuffers.keys().next().value as string;
      const evicted = this.sampleBuffers.get(oldest)!;
      this.sampleCount -= evicted.length * evicted.numberOfChannels;
      this.sampleBuffers.delete(oldest);
    }
    this.sampleBuffers.set(key, buffer);
    this.sampleCount += size * channels;
    return buffer;
  }

  playNote(track: MusicTrack, pitch: number, velocity: number, when: number, durationSeconds: number, offsetSeconds = 0): number {
    const id = track.soundfont;
    const bank = id ? this.banks.get(id) : undefined;
    this.lastPlaybackError = null;
    if (!bank) { this.lastPlaybackError = 'The assigned SF2 bank is not loaded.'; return 0; }
    const regions = bank.regions(track.bank, track.preset, pitch, clamp(Math.round(velocity * 127), 0, 127));
    if (!regions.length) return 0;
    const groups = new Set(regions.map(region => region.exclusiveClass).filter(value => value > 0));
    for (const voice of [...this.voices]) {
      if (voice.trackId !== track.id || !groups.has(voice.exclusiveClass)) continue;
      try {
        voice.gain.gain.cancelScheduledValues(this.context.currentTime);
        voice.gain.gain.setValueAtTime(0.00001, this.context.currentTime);
        voice.source.stop(this.context.currentTime + 0.002);
      } catch { /* already stopped */ }
      this.voices.delete(voice);
    }
    const start = Math.max(this.context.currentTime + 0.002, when);
    let started = 0;
    for (const region of regions) {
      try {
        const buffer = this.getSampleBuffer(id!, bank, region);
        const source = this.context.createBufferSource();
        source.buffer = buffer;
        const rootDelta = (pitch - region.rootKey) * region.scaleTuning;
        const semitones = (rootDelta + region.tuneCents) / 100;
        source.playbackRate.value = clamp(Math.pow(2, semitones / 12), 0.125, 8);
        const mode = region.loopMode & 3;
        if ((mode === 1 || mode === 3) && region.loopEnd > region.loopStart + 8) {
          source.loop = true;
          source.loopStart = clamp((region.loopStart - region.start) / region.sample.sampleRate, 0, buffer.duration);
          source.loopEnd = clamp((region.loopEnd - region.start) / region.sample.sampleRate, 0, buffer.duration);
        }
        const gain = this.context.createGain();
        const regionFilter = this.context.createBiquadFilter();
        regionFilter.type = 'lowpass';
        regionFilter.frequency.value = clamp(region.filterCutoffHz, 40, this.context.sampleRate / 2 - 1);
        regionFilter.Q.value = clamp(Math.pow(10, region.filterResonanceCb / 200), 0.5, 12);
        const trackFilter = this.context.createBiquadFilter();
        trackFilter.type = track.filter?.type ?? 'lowpass';
        trackFilter.frequency.value = clamp(track.filter?.cutoffHz ?? 8000, 40, this.context.sampleRate / 2 - 1);
        trackFilter.Q.value = clamp((track.filter?.resonance ?? 0.3) * 4, 0.25, 8);
        const pan = this.context.createStereoPanner();
        pan.pan.value = clamp(region.pan + (this.destinationForTrack ? 0 : (track.pan ?? 0)), -1, 1); // mixer owns track pan when connected
        source.connect(regionFilter);
        regionFilter.connect(trackFilter);
        trackFilter.connect(gain);
        gain.connect(pan);
        const destination = this.destinationForTrack ? this.destinationForTrack(track.id) : this.master;
        if (destination) pan.connect(destination);
        const sfAttack = region.attackSeconds;
        const sfDecay = region.decaySeconds;
        const sfRelease = region.releaseSeconds;
        const trackEnvelope = track.envelope;
        const attack = Math.max(0.002, sfAttack + (trackEnvelope?.attackMs ?? 0) / 1000);
        const decay = Math.max(0.008, sfDecay + (trackEnvelope?.decayMs ?? 0) / 1000);
        const release = Math.max(0.025, sfRelease + (trackEnvelope?.releaseMs ?? 0) / 1000);
        const sustain = clamp(region.sustainLevel * (trackEnvelope?.sustain ?? 1), 0.0005, 1);
        const duration = Math.max(0.01, durationSeconds - offsetSeconds);
        // Track volume is applied once downstream by MusicMixer.
        const peak = clamp(velocity * (this.destinationForTrack ? 1 : (track.volume ?? 0.8)) * Math.pow(10, -region.attenuationCb / 200) / Math.sqrt(regions.length), 0.0001, 1);
        const noteEnd = start + duration;
        const tailEnd = noteEnd + release;
        const heldGain = Math.max(0.00001, peak * sustain);
        const gainAt = (elapsed: number) => {
          if (elapsed < attack) return Math.max(0.00001, peak * elapsed / attack);
          return Math.max(0.00001, peak + (heldGain - peak) * Math.min(1, (elapsed - attack) / decay));
        };
        const attackLeft = Math.max(0, attack - offsetSeconds);
        const decayLeft = Math.max(0, attack + decay - offsetSeconds);
        const attackEnd = Math.min(noteEnd, start + attackLeft);
        const decayEnd = Math.min(noteEnd, start + decayLeft);
        gain.gain.setValueAtTime(gainAt(offsetSeconds), start);
        if (attackEnd > start) gain.gain.linearRampToValueAtTime(gainAt(offsetSeconds + attackEnd - start), attackEnd);
        if (decayEnd > attackEnd) gain.gain.linearRampToValueAtTime(gainAt(offsetSeconds + decayEnd - start), decayEnd);
        if (noteEnd > decayEnd) gain.gain.setValueAtTime(heldGain, noteEnd);
        gain.gain.exponentialRampToValueAtTime(0.00001, Math.max(noteEnd + 0.01, tailEnd));
        const playbackOffset = clamp(offsetSeconds * source.playbackRate.value, 0, Math.max(0, buffer.duration - 0.001));
        source.start(start, playbackOffset);
        source.stop(tailEnd + 0.02);
        const voice: Voice = { source, gain, key: `${track.id}:${pitch}`, endAt: tailEnd, exclusiveClass: region.exclusiveClass, trackId: track.id };
        this.voices.add(voice);
        source.onended = () => { this.voices.delete(voice); };
        started++;
      } catch (error) {
        // A malformed individual sample must not break the rest of a song.
        this.lastPlaybackError = error instanceof Error ? error.message : 'The SF2 region could not be played.';
      }
    }
    while (this.voices.size > this.maxVoices) {
      const oldest = this.voices.values().next().value!;
      this.voices.delete(oldest);
      try { oldest.gain.gain.cancelScheduledValues(this.context.currentTime); oldest.gain.gain.setValueAtTime(0.00001, this.context.currentTime); oldest.source.stop(this.context.currentTime + 0.001); } catch { /* voice already finished */ }
    }
    return started;
  }

  stopAll(when = this.context.currentTime) {
    for (const voice of this.voices) {
      try {
        voice.gain.gain.cancelScheduledValues(when);
        voice.gain.gain.setValueAtTime(0.00001, when);
        voice.source.stop(when + 0.002);
      } catch { /* already stopped */ }
    }
    this.voices.clear();
  }
  dispose() { this.stopAll(); this.banks.clear(); this.sampleBuffers.clear(); this.sampleCount = 0; this.master.disconnect(); }
}
