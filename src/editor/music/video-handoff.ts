/** Non-destructive handoff from Music Studio to Video Editor.
 * The rendered WAV is an ordinary media asset; the authored music project is
 * stored separately inside the video project so it can be reopened for editing.
 */
import { ensureMusicProject, isMusicProject, type MusicProject } from './project';
import { addMediaClip, defaultTimeline, isVideoTimeline, makeAsset, MAX_TIMELINE, type VideoTimeline } from '../video/timeline';
import type { VideoProject } from '../project-hub';

export type LinkedMusicSource = {
  assetId: string;
  project: MusicProject;
  renderedAt: string;
  bitDepth: 16 | 24;
  sampleRate: 44100 | 48000;
};

export function linkedMusicForAsset(project: VideoProject, assetId: string): LinkedMusicSource | undefined {
  return project.musicSources?.find(item => item.assetId === assetId);
}

export function composeMusicSoundtrack(video: VideoProject, rawMusic: MusicProject, audioPath: string,
  durationSeconds: number, bitDepth: 16 | 24 = 16, sampleRate: 44100 | 48000 = 48000): { project: VideoProject; assetId: string; created: boolean } {
  if (!isMusicProject(rawMusic)) throw new Error('Cannot link an invalid music composition.');
  if (!audioPath.trim() || audioPath.length > 4096 || !Number.isFinite(durationSeconds) ||
      durationSeconds <= 0 || durationSeconds > MAX_TIMELINE) throw new Error('The rendered soundtrack has an invalid path or duration.');
  const music = ensureMusicProject(rawMusic);
  const timeline: VideoTimeline = video.timeline ?? defaultTimeline();
  const previousLink = video.musicSources?.find(source => source.project.id === music.id &&
    timeline.assets.some(asset => asset.id === source.assetId));
  const nextSource = { renderedAt: new Date().toISOString(), project: structuredClone(music), bitDepth, sampleRate };
  if (previousLink) {
    const assetId = previousLink.assetId;
    const assets = timeline.assets.map(asset => asset.id === assetId ? {
      ...asset, name: `${music.name}.wav`, path: audioPath, duration: durationSeconds,
      revision: (asset.revision ?? 0) + 1, missing: false,
    } : asset);
    const clips = timeline.clips.map(clip => {
      if (clip.assetId !== assetId) return clip;
      // A re-rendered song may be shorter than the previous WAV. Retain the
      // edited clip position, but constrain trims to the new source duration.
      const sourceIn = Math.min(clip.sourceIn, Math.max(0, durationSeconds - 1 / 240));
      const duration = Math.min(clip.duration, Math.max(1 / 240, durationSeconds - sourceIn));
      return { ...clip, sourceIn, duration, fadeIn: Math.min(clip.fadeIn, duration),
        fadeOut: Math.min(clip.fadeOut, Math.max(0, duration - Math.min(clip.fadeIn, duration))),
        audioFadeIn: clip.audioFadeIn === undefined ? undefined : Math.min(clip.audioFadeIn, duration),
        audioFadeOut: clip.audioFadeOut === undefined ? undefined : Math.min(clip.audioFadeOut, duration),
      };
    });
    const revisedTimeline = { ...timeline, assets, clips };
    if (!isVideoTimeline(revisedTimeline)) {
      throw new Error('The refreshed song is shorter than this clip’s speed-map or source edits. Adjust its source range before updating the soundtrack.');
    }
    return { project: { ...video, timeline: revisedTimeline,
      musicSources: [...(video.musicSources ?? []).filter(item => item.assetId !== assetId), { assetId, ...nextSource }],
      updatedAt: new Date().toISOString() }, assetId, created: false };
  }
  if ((video.musicSources?.length ?? 0) >= 64) throw new Error('This video already contains the maximum number of linked compositions.');
  const asset = { ...makeAsset(`${music.name}.wav`, audioPath, 'audio', durationSeconds), hasAudio: true };
  let nextTimeline = timeline;
  if (!timeline.tracks.some(track => track.kind === 'audio' && !track.locked)) {
    if (timeline.tracks.length >= 24) throw new Error('Unlock an existing audio track before adding music.');
    nextTimeline = { ...timeline, tracks: [...timeline.tracks, { id: crypto.randomUUID(), name: 'Music Studio', kind: 'audio', muted: false, locked: false }] };
  }
  const added = addMediaClip(nextTimeline, asset, undefined, 0);
  return { project: { ...video, timeline: added.timeline,
    musicSources: [...(video.musicSources ?? []), { assetId: asset.id, ...nextSource }],
    updatedAt: new Date().toISOString() }, assetId: asset.id, created: true };
}

/** When audio media is removed in Video Editor, discard its now-orphaned link. */
export function pruneLinkedMusicSources(video: VideoProject): VideoProject {
  if (!video.musicSources?.length) return video;
  const known = new Set(video.timeline?.assets.map(asset => asset.id) ?? []);
  const retained = video.musicSources.filter(link => known.has(link.assetId));
  return retained.length === video.musicSources.length ? video : { ...video, musicSources: retained };
}
