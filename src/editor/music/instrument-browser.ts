/** The instrument library is sourced only from actually imported SoundFonts.
 * General MIDI names are optional *categories*, never fabricated presets. */
import type { MusicPresetRef, MusicSoundFontLibrary } from './project';

export type InstrumentPreset = MusicPresetRef & { libraryId: string; libraryName: string; categoryLabel: string; key: string };
export const GM_CATEGORIES = [
  'Pianos', 'Chromatic Percussion', 'Organs', 'Guitars', 'Basses', 'Strings',
  'Ensembles', 'Brass', 'Reeds', 'Pipes', 'Synth Leads', 'Synth Pads',
  'Synth Effects', 'Ethnic', 'Percussion', 'Sound Effects',
] as const;

export const favoriteKey = (libraryId: string, bank: number, preset: number) => `${libraryId}:${bank}:${preset}`;

export function presetCategory(preset: MusicPresetRef): string {
  const explicit = preset.category?.trim();
  if (explicit) return explicit.slice(0, 72);
  if (preset.bank === 128 || preset.bank === 129 || preset.bank >= 120 && /drums?|kit|percussion/i.test(preset.name)) return 'Drum Kits';
  if (preset.bank === 0 && Number.isInteger(preset.preset) && preset.preset >= 0 && preset.preset < 128) {
    return GM_CATEGORIES[Math.floor(preset.preset / 8)];
  }
  return 'Other Instruments';
}
export function flattenImportedInstruments(libraries: readonly MusicSoundFontLibrary[]): InstrumentPreset[] {
  return libraries.filter(library => library.imported && !library.source.startsWith('bundled://'))
    .flatMap(library => library.presets.map(preset => ({
      ...preset, libraryId: library.id, libraryName: library.name,
      categoryLabel: presetCategory(preset), key: favoriteKey(library.id, preset.bank, preset.preset),
    })));
}
export type InstrumentSearch = {query?: string; libraryId?: string; category?: string; favoritesOnly?: boolean; favorites?: ReadonlySet<string>};
export function filterInstruments(instruments: readonly InstrumentPreset[], options: InstrumentSearch): InstrumentPreset[] {
  const query = (options.query ?? '').normalize('NFKC').trim().toLocaleLowerCase();
  const words = query.split(/\s+/).filter(Boolean);
  return instruments.filter(preset => {
    if (options.libraryId && preset.libraryId !== options.libraryId) return false;
    if (options.category && options.category !== 'All' && preset.categoryLabel !== options.category) return false;
    if (options.favoritesOnly && !options.favorites?.has(preset.key)) return false;
    if (!words.length) return true;
    const haystack = `${preset.name} ${preset.categoryLabel} ${preset.libraryName} ${preset.bank} ${preset.preset} ${String(preset.preset).padStart(3,'0')}`.normalize('NFKC').toLocaleLowerCase();
    return words.every(word => haystack.includes(word));
  });
}
export function parseInstrumentFavorites(value: unknown): Set<string> {
  if (!Array.isArray(value)) return new Set();
  return new Set(value.filter((item): item is string => typeof item === 'string' && item.length <= 256).slice(0, 4096));
}
