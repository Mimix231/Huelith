/** Round 24 — cheap, non-destructive project dependency audit.
 * Project format validation protects JSON structure; this audit verifies that
 * imported media can still be found without decoding or loading it all first.
 */
import { isMusicProject, type MusicAudioAsset, type MusicProject, type MusicSoundFontLibrary } from './project';
import { probeMusicAudioAsset } from './audio-assets';
import { probeSoundFontLibrary } from './soundfonts';

export type MusicHealthIssue = {
  type: 'audio' | 'soundfont' | 'project'; id: string; name: string;
  message: string; references: number;
};
export type MusicHealthReport = { checkedAt: number; audioCount: number; bankCount: number;
  missing: MusicHealthIssue[]; unreferencedAudio: MusicAudioAsset[]; ready: boolean };

/** Reports only currently referenced media. Unused assets are listed separately
 * and are never deleted automatically—another project may use their cached file. */
export async function inspectMusicProjectMedia(project: MusicProject,
  audioAvailable: (item: MusicAudioAsset) => Promise<boolean> = probeMusicAudioAsset,
  bankAvailable: (item: MusicSoundFontLibrary) => Promise<boolean> = probeSoundFontLibrary): Promise<MusicHealthReport> {
  const usedAudio = new Map<string, number>();
  const usedBanks = new Map<string, number>();
  for (const track of project.tracks) {
    for (const clip of track.audioClips ?? []) usedAudio.set(clip.assetId, (usedAudio.get(clip.assetId) ?? 0) + 1);
    if (track.instrument !== 'audio' && track.soundfont && track.patterns.some(p=>p.notes.length))
      usedBanks.set(track.soundfont, (usedBanks.get(track.soundfont) ?? 0) + 1);
  }
  const audio = new Map((project.audioAssets ?? []).map(item => [item.id, item]));
  const banks = new Map((project.soundfonts ?? []).map(item => [item.id, item]));
  const missing: MusicHealthIssue[] = [];
  const add = (type: MusicHealthIssue['type'], id: string, name: string, message: string, references: number) =>
    missing.push({ type, id, name, message, references });
  if (!isMusicProject(project as unknown)) add('project',project.id,project.name,'Project structure is invalid; saving is unsafe.',0);
  // Sequential, bounded IO prevents a huge project from issuing hundreds of disk
  // requests at the same moment. The report remains explicitly user-triggered.
  for (const [id, references] of usedAudio) {
    const asset = audio.get(id);
    if (!asset) { add('audio',id,'Unknown audio','Audio clip refers to an asset not listed in the project.',references);continue; }
    if (!(await audioAvailable(asset).catch(()=>false))) add('audio',id,asset.name,'Source unavailable. Relink the original recording or audio file.',references);
  }
  for (const [id, references] of usedBanks) {
    const bank = banks.get(id);
    if (!bank) { add('soundfont',id,'Unknown SoundFont','MIDI track refers to an SF2 bank not listed in the project.',references);continue; }
    if (!(await bankAvailable(bank).catch(()=>false))) add('soundfont',id,bank.name,'SoundFont missing. Reimport or relink this .sf2 bank.',references);
  }
  return { checkedAt: Date.now(), audioCount: usedAudio.size, bankCount: usedBanks.size, missing,
    unreferencedAudio:(project.audioAssets??[]).filter(asset=>!usedAudio.has(asset.id)), ready: !missing.length };
}
