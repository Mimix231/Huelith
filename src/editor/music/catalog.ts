import type { MusicInsertType, MusicPresetRef, MusicSoundFontLibrary } from './project';

export type MusicBrowserPane = 'library' | 'instruments' | 'soundfonts' | 'loops' | 'samples' | 'presets';
export type BrowserChip = { id: string; label: string };
export type LoopAsset = { id: string; name: string; bpm: number; bars: number; tint: string; category: string };
export type SampleAsset = { id: string; name: string; type: 'one-shot' | 'texture'; tint: string; category: string };
export type InstrumentPalette = { id: string; label: string; description: string; bank: number; preset: number; icon: 'keys' | 'pad' | 'strings' | 'lead' | 'drums' };

export const MUSIC_BROWSER_PANES: readonly BrowserChip[] = [
  { id: 'library', label: 'Library' },
  { id: 'instruments', label: 'Instruments' },
  { id: 'soundfonts', label: 'SoundFonts' },
  { id: 'loops', label: 'Loops' },
  { id: 'samples', label: 'Samples' },
  { id: 'presets', label: 'Presets' },
];

export const INSTRUMENT_PALETTE: readonly InstrumentPalette[] = [
  { id: 'grand-piano', label: 'Grand Piano', description: 'Classic melodic piano for sketches and themes.', bank: 0, preset: 0, icon: 'keys' },
  { id: 'choir-pad', label: 'Choir Pad', description: 'Wide evolving pad built for ambient harmony.', bank: 0, preset: 91, icon: 'pad' },
  { id: 'orchestral-strings', label: 'Orchestral Strings', description: 'String ensemble for cinematic layers.', bank: 0, preset: 48, icon: 'strings' },
  { id: 'retro-lead', label: 'Retro Lead', description: 'Sharp synth lead for hooks and arps.', bank: 0, preset: 80, icon: 'lead' },
  { id: 'studio-drums', label: 'Studio Drums', description: 'General MIDI drum kit for grooves.', bank: 128, preset: 0, icon: 'drums' },
];

export const DEMO_LOOP_ASSETS: readonly LoopAsset[] = [
  { id: 'aurora-arp', name: 'Aurora Arp', bpm: 120, bars: 4, tint: '#9a79ff', category: 'Arps' },
  { id: 'cinematic-pulse', name: 'Cinematic Pulse', bpm: 120, bars: 8, tint: '#4bb8ff', category: 'Motion' },
  { id: 'velvet-beat', name: 'Velvet Beat', bpm: 108, bars: 4, tint: '#f2b55e', category: 'Drums' },
  { id: 'choir-rise', name: 'Choir Rise', bpm: 120, bars: 2, tint: '#ff8fe0', category: 'Transitions' },
];
export const DEMO_SAMPLE_ASSETS: readonly SampleAsset[] = [
  { id: 'spark-hit', name: 'Spark Hit', type: 'one-shot', tint: '#9b84ff', category: 'Impacts' },
  { id: 'paper-noise', name: 'Paper Noise', type: 'texture', tint: '#67cfd0', category: 'Textures' },
  { id: 'vinyl-drop', name: 'Vinyl Drop', type: 'one-shot', tint: '#ff9e7a', category: 'FX' },
  { id: 'night-wind', name: 'Night Wind', type: 'texture', tint: '#68a1ff', category: 'Atmospheres' },
];
export const INSERT_EFFECT_TYPES: readonly MusicInsertType[] = ['eq', 'reverb', 'chorus', 'delay', 'compressor', 'limiter'];

export function flattenPresets(soundfonts: readonly MusicSoundFontLibrary[] | undefined): MusicPresetRef[] {
  return (soundfonts ?? []).flatMap(font => font.presets.map(preset => ({ ...preset, name: `${String(preset.bank).padStart(3, '0')} — ${preset.name}` })));
}
