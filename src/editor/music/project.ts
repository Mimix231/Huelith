/** Standalone, versioned Music Studio project format. MIDI data is expressed in beats,
 * never in video frames or WebAudio seconds. The format evolves independently of
 * image / animation documents and video timelines. Round 14 expands the schema with
 * optional SoundFont library metadata and per-track synthesis shaping controls.
 */
export type MusicNote = { id: string; pitch: number; beat: number; length: number; velocity: number };
export type MusicPattern = { id: string; name: string; start: number; length: number; notes: MusicNote[] };
/** Referenced audio media is stored separately from the JSON project (local path
 * or IndexedDB asset). No base64 PCM or giant waveforms are serialized. */
export type MusicAudioAsset = { id: string; name: string; source: string; durationSeconds: number;
  sampleRate: number; channels: number; bytes: number; recorded: boolean; waveform: number[] };
export type MusicAudioClip = { id: string; assetId: string; startBeat: number;
  sourceInSec: number; sourceOutSec: number; gain: number; fadeInSec: number; fadeOutSec: number;
  fadeInOriginSec?: number; fadeOutOriginSec?: number };
export const audioClipLengthBeats = (clip: MusicAudioClip, bpm: number) => (clip.sourceOutSec - clip.sourceInSec) * bpm / 60;
export const MAX_AUDIO_ASSETS = 256;
export const MAX_AUDIO_CLIPS_PER_TRACK = 2048;
export type MusicInsertType = 'eq' | 'reverb' | 'chorus' | 'delay' | 'compressor' | 'limiter';
export type MusicEnvelope = { attackMs: number; decayMs: number; sustain: number; releaseMs: number };
export type MusicFilter = { type: 'lowpass' | 'highpass' | 'bandpass' | 'notch'; cutoffHz: number; resonance: number };
export type MusicEffectParameterKey = 'lowDb' | 'midDb' | 'highDb' | 'midHz' | 'midQ'
  | 'mix' | 'decaySec' | 'timeMs' | 'feedback' | 'rateHz' | 'depthMs'
  | 'thresholdDb' | 'ratio' | 'attackMs' | 'releaseMs';
export type MusicEffectParameters = Partial<Record<MusicEffectParameterKey, number>>;
export type MusicTrackEffect = { id: string; type: MusicInsertType; enabled: boolean; params?: MusicEffectParameters };
export type MusicMasterSettings = { inputDb: number; outputDb: number; thresholdDb: number; limiterEnabled: boolean; normalizeWav: boolean; targetPeakDb: number };
export type MusicAuxSettings = { reverbWet: number; reverbSeconds: number; delayMs: number; delayFeedback: number; delayWet: number };
export type MusicAutomationPoint = { id: string; beat: number; value: number };
export type MusicTrackAutomation = { volume: MusicAutomationPoint[]; pan: MusicAutomationPoint[]; sendA?: MusicAutomationPoint[]; sendB?: MusicAutomationPoint[] };
export type MusicPresetRef = { bank: number; preset: number; name: string; category?: string };
export type MusicSoundFontLibrary = {
  id: string;
  name: string;
  subtitle: string;
  source: string;
  imported: boolean;
  presetCount: number;
  presets: MusicPresetRef[];
};
export type MusicTrack = {
  id: string;
  name: string;
  color: string;
  instrument: 'soundfont' | 'drums' | 'audio';
  soundfont?: string;
  presetName?: string;
  bank: number;
  preset: number;
  mute: boolean;
  solo: boolean;
  armed: boolean;
  volume: number;
  pan: number;
  output: 'master' | 'bus-a' | 'bus-b';
  sendA: number;
  sendB: number;
  envelope: MusicEnvelope;
  filter: MusicFilter;
  effects: MusicTrackEffect[];
  automation?: MusicTrackAutomation;
  patterns: MusicPattern[];
  audioClips?: MusicAudioClip[];
  frozenFromTrackId?: string;
  frozenOriginalMute?: boolean;
  frozenOriginalSolo?: boolean;
};
export type MusicProject = {
  format: 'huelith-music';
  version: 1;
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  bpm: number;
  timeSignature: { numerator: number; denominator: 2 | 4 | 8 | 16 };
  loop: { enabled: boolean; start: number; end: number };
  soundfonts?: MusicSoundFontLibrary[];
  mastering?: MusicMasterSettings;
  aux?: MusicAuxSettings;
  tracks: MusicTrack[];
  audioAssets?: MusicAudioAsset[];
};

const COLORS = ['#b78cff', '#6db7ff', '#5fd0b3', '#ff83d7', '#f6c56e', '#8aa5ff', '#8ce3ff', '#ff9e7a'];
const DEFAULT_ENVELOPE: MusicEnvelope = { attackMs: 10, decayMs: 250, sustain: 0.8, releaseMs: 1200 };
const DEFAULT_FILTER: MusicFilter = { type: 'lowpass', cutoffHz: 8000, resonance: 0.3 };
export const DEFAULT_MASTERING: Readonly<MusicMasterSettings> = {
  inputDb: 0, outputDb: -1.3, thresholdDb: -1.5, limiterEnabled: true, normalizeWav: false, targetPeakDb: -1,
};
export const DEFAULT_AUX: Readonly<MusicAuxSettings> = {
  reverbWet: 0.32, reverbSeconds: 1.25, delayMs: 280, delayFeedback: 0.28, delayWet: 0.34,
};
/** Hard bounds shared by editing, save validation, and the Web Audio graph. */
export const MUSIC_EFFECT_PARAMETER_BOUNDS: Readonly<Record<MusicInsertType, Partial<Record<MusicEffectParameterKey, readonly [number, number]>>>> = {
  eq: { lowDb: [-18,18], midDb: [-18,18], highDb: [-18,18], midHz: [120,10000], midQ: [0.1,8] },
  reverb: { mix: [0,1], decaySec: [0.25,4] },
  chorus: { mix: [0,1], rateHz: [0.1,5], depthMs: [0,12] },
  delay: { mix: [0,1], timeMs: [30,1200], feedback: [0,0.78] },
  compressor: { thresholdDb: [-48,0], ratio: [1,20], attackMs: [1,200], releaseMs: [25,1000] },
  limiter: { thresholdDb: [-18,0], releaseMs: [20,500] },
};
export function normalizedEffectParams(effect: MusicTrackEffect): MusicEffectParameters | undefined {
  if (!effect.params) return undefined;
  const limits = MUSIC_EFFECT_PARAMETER_BOUNDS[effect.type];
  const next: MusicEffectParameters = {};
  for (const [key, value] of Object.entries(effect.params)) {
    const bounds = limits[key as MusicEffectParameterKey];
    if (bounds && typeof value === 'number' && Number.isFinite(value)) {
      next[key as MusicEffectParameterKey] = Math.max(bounds[0], Math.min(bounds[1], value));
    }
  }
  return next;
}
export function normalizedMastering(value: Partial<MusicMasterSettings> | undefined): MusicMasterSettings {
  const bounded = (v: number | undefined, defaultValue: number, min: number, max: number) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.max(min,Math.min(max,v)) : defaultValue;
  return {
    inputDb: bounded(value?.inputDb, DEFAULT_MASTERING.inputDb,-24,24),
    outputDb: bounded(value?.outputDb, DEFAULT_MASTERING.outputDb,-24,12),
    thresholdDb: bounded(value?.thresholdDb,DEFAULT_MASTERING.thresholdDb,-18,0),
    limiterEnabled: typeof value?.limiterEnabled === 'boolean' ? value.limiterEnabled : DEFAULT_MASTERING.limiterEnabled,
    normalizeWav: typeof value?.normalizeWav === 'boolean' ? value.normalizeWav : DEFAULT_MASTERING.normalizeWav,
    targetPeakDb: bounded(value?.targetPeakDb, DEFAULT_MASTERING.targetPeakDb,-12,-0.1),
  };
}
export function normalizedAux(value: Partial<MusicAuxSettings> | undefined): MusicAuxSettings {
  const bounded = (v: number | undefined,defaultValue:number,min:number,max:number) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.max(min,Math.min(max,v)) : defaultValue;
  return {
    reverbWet: bounded(value?.reverbWet,DEFAULT_AUX.reverbWet,0,1),
    reverbSeconds: bounded(value?.reverbSeconds,DEFAULT_AUX.reverbSeconds,0.25,4),
    delayMs: bounded(value?.delayMs,DEFAULT_AUX.delayMs,30,1200),
    delayFeedback: bounded(value?.delayFeedback,DEFAULT_AUX.delayFeedback,0,0.78),
    delayWet: bounded(value?.delayWet,DEFAULT_AUX.delayWet,0,1),
  };
}
const DEFAULT_TRACK_EFFECTS: readonly MusicInsertType[] = ['eq', 'reverb'];
const DEFAULT_DRUM_EFFECTS: readonly MusicInsertType[] = ['eq', 'compressor'];
const uuid = () => crypto.randomUUID();

export const beatsPerBar = (p: MusicProject) => p.timeSignature.numerator * 4 / p.timeSignature.denominator;
export const projectLengthBeats = (p: MusicProject) => Math.max(beatsPerBar(p) * 8, ...p.tracks.flatMap(t => [
  ...t.patterns.map(c => c.start + c.length),
  ...(t.audioClips ?? []).map(c => c.startBeat + audioClipLengthBeats(c,p.bpm))]));
export const dbFromLinearSend = (value: number) => `${value >= 0 ? '+' : ''}${value.toFixed(1)} dB`;

function makeEffects(instrument: MusicTrack['instrument']): MusicTrackEffect[] {
  const preset = instrument === 'drums' || instrument === 'audio' ? DEFAULT_DRUM_EFFECTS : DEFAULT_TRACK_EFFECTS;
  return preset.map(type => ({ id: uuid(), type, enabled: true }));
}
export function enrichMusicTrack(track: MusicTrack, index = 0): MusicTrack {
  const instrument = track.instrument ?? 'soundfont';
  const libraryId = track.soundfont;
  const presetName = track.instrument==='audio' ? 'Recorded and imported audio' : track.presetName ?? (libraryId ? 'Imported preset' : 'Import a SoundFont');
  return {
    id: track.id,
    name: track.name || `Track ${index + 1}`,
    color: /^#[0-9a-fA-F]{6}$/.test(track.color) ? track.color : COLORS[index % COLORS.length],
    instrument,
    soundfont: libraryId,
    presetName,
    bank: Number.isInteger(track.bank) ? track.bank : 0,
    preset: Number.isInteger(track.preset) ? track.preset : 0,
    mute: Boolean(track.mute),
    solo: Boolean(track.solo),
    armed: Boolean(track.armed),
    volume: typeof track.volume === 'number' && Number.isFinite(track.volume) ? Math.min(2, Math.max(0, track.volume)) : 0.8,
    pan: typeof track.pan === 'number' && Number.isFinite(track.pan) ? Math.min(1, Math.max(-1, track.pan)) : 0,
    output: track.output === 'bus-a' || track.output === 'bus-b' ? track.output : 'master',
    sendA: typeof track.sendA === 'number' && Number.isFinite(track.sendA) ? Math.min(6, Math.max(-36, track.sendA)) : -12,
    sendB: typeof track.sendB === 'number' && Number.isFinite(track.sendB) ? Math.min(6, Math.max(-36, track.sendB)) : -18,
    envelope: {
      attackMs: typeof track.envelope?.attackMs === 'number' ? Math.min(4000, Math.max(0, track.envelope.attackMs)) : DEFAULT_ENVELOPE.attackMs,
      decayMs: typeof track.envelope?.decayMs === 'number' ? Math.min(8000, Math.max(10, track.envelope.decayMs)) : DEFAULT_ENVELOPE.decayMs,
      sustain: typeof track.envelope?.sustain === 'number' ? Math.min(1, Math.max(0, track.envelope.sustain)) : DEFAULT_ENVELOPE.sustain,
      releaseMs: typeof track.envelope?.releaseMs === 'number' ? Math.min(12000, Math.max(20, track.envelope.releaseMs)) : DEFAULT_ENVELOPE.releaseMs,
    },
    filter: {
      type: track.filter?.type === 'highpass' || track.filter?.type === 'bandpass' || track.filter?.type === 'notch' ? track.filter.type : 'lowpass',
      cutoffHz: typeof track.filter?.cutoffHz === 'number' ? Math.min(20_000, Math.max(40, track.filter.cutoffHz)) : DEFAULT_FILTER.cutoffHz,
      resonance: typeof track.filter?.resonance === 'number' ? Math.min(2, Math.max(0.1, track.filter.resonance)) : DEFAULT_FILTER.resonance,
    },
    effects: Array.isArray(track.effects) ? track.effects.map((effect, effectIndex) => ({
      id: typeof effect.id === 'string' && effect.id ? effect.id : `${track.id}-fx-${effectIndex}`,
      type: effect.type,
      enabled: effect.enabled !== false,
      params: normalizedEffectParams(effect),
    })).filter(effect => ['eq','reverb','chorus','delay','compressor','limiter'].includes(effect.type)) : makeEffects(instrument),
    automation: {
      volume: Array.isArray(track.automation?.volume) ? track.automation.volume.map(point => ({ ...point })) : [],
      pan: Array.isArray(track.automation?.pan) ? track.automation.pan.map(point => ({ ...point })) : [],
      sendA: Array.isArray(track.automation?.sendA) ? track.automation.sendA.map(point => ({ ...point })) : [],
      sendB: Array.isArray(track.automation?.sendB) ? track.automation.sendB.map(point => ({ ...point })) : [],
    },
    patterns: Array.isArray(track.patterns) ? track.patterns : [],
    audioClips: Array.isArray(track.audioClips) ? track.audioClips.map(clip => ({ ...clip })) : [],
    frozenFromTrackId: track.frozenFromTrackId,
    frozenOriginalMute: track.frozenOriginalMute,
    frozenOriginalSolo: track.frozenOriginalSolo,
  };
}
/** Legacy project files may reference sample-free bundled:// catalog entries. Do not
 * claim such banks exist, and do not silently map them to a different SF2. */
export function ensureMusicProject(project: MusicProject): MusicProject {
  const soundfonts = (project.soundfonts ?? []).filter(font => font.imported && !font.source.startsWith('bundled://'))
    .map(font => ({ ...font, presets: font.presets.map(preset => ({ ...preset })) }));
  const available = new Set(soundfonts.map(font => font.id));
  const tracks = project.tracks.map((track, index) => {
    const normalized = enrichMusicTrack(track, index);
    if (normalized.soundfont && !available.has(normalized.soundfont)) {
      return { ...normalized, soundfont: undefined, presetName: 'Import a SoundFont' };
    }
    return normalized;
  });
  return { ...project, soundfonts, audioAssets: (project.audioAssets ?? []).map(asset => ({ ...asset, waveform: [...asset.waveform] })), tracks, mastering: normalizedMastering(project.mastering), aux: normalizedAux(project.aux) };
}
export function findPresetName(soundfonts: readonly MusicSoundFontLibrary[] | undefined, libraryId: string | undefined, bank: number, preset: number): string {
  return soundfonts?.find(font => font.id === libraryId)?.presets.find(item => item.bank === bank && item.preset === preset)?.name ?? 'Preset';
}
export function newMusicTrack(name: string, instrument: MusicTrack['instrument'] = 'soundfont', index = 0): MusicTrack {
  const defaults = instrument === 'drums' ? { soundfont: undefined, bank: 128, preset: 0, presetName: 'Import a drum SoundFont' } : { soundfont: undefined, bank: 0, preset: 0, presetName: instrument === 'audio' ? 'Imported/recorded audio' : 'Import a SoundFont' };
  return enrichMusicTrack({
    id: uuid(),
    name,
    color: COLORS[index % COLORS.length],
    instrument,
    soundfont: defaults.soundfont,
    bank: defaults.bank,
    preset: defaults.preset,
    presetName: defaults.presetName,
    mute: false,
    solo: false,
    armed: false,
    volume: 0.8,
    pan: 0,
    output: 'master',
    sendA: -12,
    sendB: -18,
    envelope: { ...DEFAULT_ENVELOPE },
    filter: { ...DEFAULT_FILTER },
    effects: makeEffects(instrument),
    automation: { volume: [], pan: [], sendA: [], sendB: [] },
    patterns: [],
    audioClips: [],
  }, index);
}
export function newMusicProject(name = 'Untitled composition'): MusicProject {
  const now = new Date().toISOString();
  return ensureMusicProject({
    format: 'huelith-music', version: 1, id: uuid(), name: name.trim() || 'Untitled composition',
    createdAt: now, updatedAt: now, bpm: 120, timeSignature: { numerator: 4, denominator: 4 },
    loop: { enabled: false, start: 0, end: 16 }, soundfonts: [],
    mastering: { ...DEFAULT_MASTERING }, aux: { ...DEFAULT_AUX }, audioAssets: [],
    tracks: [newMusicTrack('Grand Piano', 'soundfont', 0), newMusicTrack('Orchestral Strings', 'soundfont', 2), newMusicTrack('Drums', 'drums', 4)],
  });
}
export function addMusicPattern(project: MusicProject, trackId: string, start: number): MusicProject {
  const base = ensureMusicProject(project);
  const bar = beatsPerBar(base), aligned = Math.max(0, Math.floor(start / bar) * bar);
  return { ...base, tracks: base.tracks.map(track => track.id === trackId ? {
    ...track, patterns: [...track.patterns, { id: uuid(), name: 'Pattern', start: aligned, length: bar * 4, notes: [] }]
  } : track) };
}
export function moveMusicPattern(project: MusicProject, trackId: string, patternId: string, start: number): MusicProject {
  const base = ensureMusicProject(project);
  return { ...base, tracks: base.tracks.map(track => track.id !== trackId ? track : { ...track,
    patterns: track.patterns.map(pattern => pattern.id !== patternId ? pattern : { ...pattern, start: Math.max(0, Math.round(start * 4) / 4) }) }) };
}
export function setMusicNotes(project: MusicProject, trackId: string, patternId: string, notes: MusicNote[]): MusicProject {
  const base = ensureMusicProject(project);
  return { ...base, tracks: base.tracks.map(track => track.id !== trackId ? track : { ...track,
    patterns: track.patterns.map(pattern => pattern.id !== patternId ? pattern : { ...pattern, notes }) }) };
}

const object = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const int = (n: unknown, min: number, max: number) => Number.isInteger(n) && (n as number) >= min && (n as number) <= max;
const num = (n: unknown, min: number, max: number) => typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max;
const str = (s: unknown, max = 120) => typeof s === 'string' && s.length > 0 && s.length <= max;
function isNote(v: unknown): v is MusicNote {
  return object(v) && str(v.id) && int(v.pitch, 0, 127) && num(v.beat, 0, 1_000_000)
    && num(v.length, 1 / 128, 1_000_000) && num(v.velocity, 0, 1);
}
function isPattern(v: unknown): v is MusicPattern {
  return object(v) && str(v.id) && str(v.name) && num(v.start, 0, 1_000_000)
    && num(v.length, 1 / 128, 1_000_000) && Array.isArray(v.notes) && v.notes.length <= 16_384
    && v.notes.every(isNote) && new Set(v.notes.map((n: MusicNote) => n.id)).size === v.notes.length
    && v.notes.every((n: MusicNote) => n.beat + n.length <= (v.length as number) + 0.001);
}
function isEffects(v: unknown): boolean {
  return Array.isArray(v) && v.length <= 32 && new Set(v.map(fx => object(fx) ? fx.id : undefined)).size===v.length && v.every(effect => {
    if (!object(effect) || !str(effect.id,256) || !['eq','reverb','chorus','delay','compressor','limiter'].includes(effect.type)
        || typeof effect.enabled !== 'boolean') return false;
    if (effect.params === undefined) return true; // Round 13–21 projects are valid.
    if (!object(effect.params) || Object.keys(effect.params).length > 16) return false;
    const limits = MUSIC_EFFECT_PARAMETER_BOUNDS[effect.type as MusicInsertType];
    return Object.entries(effect.params).every(([key,value]) => {
      const range = limits[key as MusicEffectParameterKey];
      return range && num(value,range[0],range[1]);
    });
  });
}
function isEnvelope(v: unknown): boolean {
  return object(v) && num(v.attackMs, 0, 4000) && num(v.decayMs, 10, 8000) && num(v.sustain, 0, 1) && num(v.releaseMs, 20, 12000);
}
function isFilter(v: unknown): boolean {
  return object(v) && ['lowpass','highpass','bandpass','notch'].includes(v.type) && num(v.cutoffHz, 40, 20_000) && num(v.resonance, 0.1, 2);
}
function isPresetRef(v: unknown): boolean {
  return object(v) && int(v.bank, 0, 16383) && int(v.preset, 0, 127) && str(v.name, 128) && (v.category === undefined || str(v.category, 64));
}
function isSoundFontLibrary(v: unknown): v is MusicSoundFontLibrary {
  return object(v) && str(v.id, 128) && str(v.name, 256) && str(v.subtitle, 256) && str(v.source, 512) && typeof v.imported === 'boolean' && int(v.presetCount, 1, 16384) && Array.isArray(v.presets) && v.presets.every(isPresetRef);
}
function isAutomationPoints(value: unknown, min: number, max: number): boolean {
  return Array.isArray(value) && value.length <= 4096 && value.every(point =>
    object(point) && str(point.id, 128) && num(point.beat, 0, 1_000_000) && num(point.value, min, max))
    && new Set(value.map((point: MusicAutomationPoint) => point.id)).size === value.length;
}
function isAutomation(value: unknown): boolean {
  return object(value) && isAutomationPoints(value.volume,0,2) && isAutomationPoints(value.pan,-1,1)
    && (value.sendA === undefined || isAutomationPoints(value.sendA,-36,6))
    && (value.sendB === undefined || isAutomationPoints(value.sendB,-36,6));
}
function isMastering(v: unknown): boolean {
  return object(v) && num(v.inputDb,-24,24) && num(v.outputDb,-24,12)
    && num(v.thresholdDb,-18,0) && typeof v.limiterEnabled === 'boolean'
    && (v.normalizeWav===undefined || typeof v.normalizeWav==='boolean')
    && (v.targetPeakDb===undefined || num(v.targetPeakDb,-12,-0.1));
}
function isAuxSettings(v: unknown): boolean {
  return object(v) && num(v.reverbWet,0,1) && num(v.reverbSeconds,0.25,4)
    && num(v.delayMs,30,1200) && num(v.delayFeedback,0,0.78) && num(v.delayWet,0,1);
}
function isAudioAsset(v: unknown): v is MusicAudioAsset {
  return object(v) && str(v.id,128) && str(v.name,256) && str(v.source,4096)
    && num(v.durationSeconds,0.001,7200) && int(v.sampleRate,8000,192000)
    && int(v.channels,1,8) && int(v.bytes,44,1024*1024*1024)
    && typeof v.recorded==='boolean' && Array.isArray(v.waveform) && v.waveform.length<=1024
    && v.waveform.every((peak:unknown)=>num(peak,0,1));
}
function isAudioClip(v: unknown): v is MusicAudioClip {
  return object(v) && str(v.id,128) && str(v.assetId,128) && num(v.startBeat,0,1_000_000)
    && num(v.sourceInSec,0,7200) && num(v.sourceOutSec,0.001,7200)
    && v.sourceOutSec>v.sourceInSec && num(v.gain,0,2)
    && num(v.fadeInSec,0,60) && num(v.fadeOutSec,0,60)
    && (v.fadeInOriginSec===undefined || num(v.fadeInOriginSec,0,7200))
    && (v.fadeOutOriginSec===undefined || num(v.fadeOutOriginSec,0,7200))
    && (v.fadeInOriginSec!==undefined || v.fadeOutOriginSec!==undefined
      || v.fadeInSec+v.fadeOutSec<=v.sourceOutSec-v.sourceInSec+0.001);
}
function isTrack(v: unknown): v is MusicTrack {
  return object(v) && str(v.id) && str(v.name) && typeof v.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(v.color)
    && (v.instrument === 'soundfont' || v.instrument === 'drums' || v.instrument === 'audio')
    && (v.frozenFromTrackId === undefined || str(v.frozenFromTrackId,128))
    && (v.frozenOriginalMute === undefined || typeof v.frozenOriginalMute==='boolean')
    && (v.frozenOriginalSolo === undefined || typeof v.frozenOriginalSolo==='boolean')
    && (v.soundfont === undefined || str(v.soundfont, 512))
    && (v.presetName === undefined || str(v.presetName, 256))
    && int(v.bank, 0, 16383) && int(v.preset, 0, 127)
    && typeof v.mute === 'boolean' && typeof v.solo === 'boolean' && typeof v.armed === 'boolean'
    && num(v.volume, 0, 2) && num(v.pan, -1, 1)
    && (v.output === undefined || ['master', 'bus-a', 'bus-b'].includes(v.output))
    && (v.sendA === undefined || num(v.sendA, -36, 6)) && (v.sendB === undefined || num(v.sendB, -36, 6))
    && (v.envelope === undefined || isEnvelope(v.envelope))
    && (v.filter === undefined || isFilter(v.filter))
    && (v.effects === undefined || isEffects(v.effects))
    && (v.automation === undefined || isAutomation(v.automation))
    && Array.isArray(v.patterns) && v.patterns.length <= 2048
    && v.patterns.every(isPattern) && new Set(v.patterns.map((p: MusicPattern) => p.id)).size === v.patterns.length
    && (v.audioClips === undefined || (Array.isArray(v.audioClips) && v.audioClips.length <= MAX_AUDIO_CLIPS_PER_TRACK
       && v.audioClips.every(isAudioClip)
       && new Set(v.audioClips.map((c:MusicAudioClip)=>c.id)).size===v.audioClips.length));
}
/** Refuse invalid and oversized projects before they reach editable state. Accept
 * Round 13 files while still permitting Round 14 additions. */
export function isMusicProject(v: unknown): v is MusicProject {
  if (!object(v) || v.format !== 'huelith-music' || v.version !== 1 || !str(v.id)
    || !str(v.name, 256) || !str(v.createdAt, 64) || !str(v.updatedAt, 64)
    || !num(v.bpm, 20, 300) || !object(v.timeSignature)
    || !int(v.timeSignature.numerator, 1, 16)
    || ![2, 4, 8, 16].includes(v.timeSignature.denominator as number)
    || !object(v.loop) || typeof v.loop.enabled !== 'boolean'
    || !num(v.loop.start, 0, 1_000_000) || !num(v.loop.end, 0, 1_000_000)
    || (v.loop.end as number) <= (v.loop.start as number)
    || (v.mastering !== undefined && !isMastering(v.mastering))
    || (v.aux !== undefined && !isAuxSettings(v.aux))
    || (v.soundfonts !== undefined && (!Array.isArray(v.soundfonts) || v.soundfonts.length > 256 || !v.soundfonts.every(isSoundFontLibrary)))
    || (v.audioAssets !== undefined && (!Array.isArray(v.audioAssets) || v.audioAssets.length>MAX_AUDIO_ASSETS
      || !v.audioAssets.every(isAudioAsset)))
    || !Array.isArray(v.tracks) || v.tracks.length > 128 || !v.tracks.every(isTrack)) return false;
  const assets = new Map<string,MusicAudioAsset>((v.audioAssets??[]).map((asset: MusicAudioAsset)=>[asset.id,asset] as const));
  if(assets.size !== (v.audioAssets??[]).length) return false;
  if(v.tracks.some((track:MusicTrack)=> (track.audioClips??[]).some(clip=> {
      const asset=assets.get(clip.assetId);
      return !asset || clip.sourceOutSec>asset.durationSeconds+0.001;
    })))return false;
  return new Set(v.tracks.map((t: MusicTrack) => t.id)).size === v.tracks.length;
}
