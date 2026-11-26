/** Offline Music Studio export: identical mixer graph and SF2 voices as live playback.
 * WAV is PCM 16/24-bit, 2 channels, with deterministic clipping and RIFF sizing.
 */
import { ensureMusicProject, projectLengthBeats, type MusicProject } from './project';
import { MusicMixer } from './mixer';
import { midiEvents } from './transport';
import { SoundFontEngine } from './soundfont-engine';
import { getSoundFontBank } from './soundfonts';
import { prepareMusicAudioAssets } from './audio-assets';
import { MusicSamplePlayer } from './sample-player';

export type WavBits = 16 | 24;
export type WavSampleRate = 44100 | 48000;
export type MusicWavAnalysis = { inputPeakDb: number; inputRmsDb: number; appliedGainDb: number; outputPeakDb: number };
export type MusicWavOptions = { bits: WavBits; sampleRate: WavSampleRate;
  onAnalysis?: (report:MusicWavAnalysis)=>void };
export function analyzeMusicAudio(audio: Pick<AudioBuffer,'length'|'numberOfChannels'|'getChannelData'>): {peak:number;rms:number} {
  let peak=0,sum=0,count=0;
  for(let channel=0;channel<Math.min(2,audio.numberOfChannels);channel++){
    const samples=audio.getChannelData(channel);
    for(let i=0;i<audio.length;i++){
      const value=Number.isFinite(samples[i])?samples[i]:0;
      peak=Math.max(peak,Math.abs(value));sum+=value*value;
    }
    count+=audio.length;
  }
  return {peak,rms:count?Math.sqrt(sum/count):0};
}
const toDb=(amplitude:number)=>amplitude>0?20*Math.log10(amplitude):-96;
export function normalizationGain(peak:number,targetPeakDb:number):number {
  if(!Number.isFinite(peak)||peak<=.000001)return 1;
  if(!Number.isFinite(targetPeakDb)||targetPeakDb < -12 || targetPeakDb > -.1)
    throw new Error('WAV target peak must be between -12 and -0.1 dBFS.');
  return Math.pow(10,targetPeakDb/20)/peak;
}
const MAX_OFFLINE_BYTES = 240 * 1024 * 1024;
const MAX_EVENTS = 15_000; // retain bounded source-node memory during offline rendering
const MAX_DURATION_SECONDS = 8 * 60;

export type MusicWavBudget = { seconds: number; frames: number; estimatedBytes: number;
  audibleMidiEvents: number; audibleAudioClips: number; supported: boolean; reason?: string };
/** Fast export preflight: compute exactly the same duration and memory budget as
 * renderMusicWav, without loading SF2 samples or creating an OfflineAudioContext. */
export function planMusicWav(project:MusicProject,bits:WavBits,sampleRate:WavSampleRate):MusicWavBudget {
  const events=midiEvents(project);
  const anySolo=project.tracks.some(track=>track.solo);
  const audible=project.tracks.filter(track=>!track.mute&&(!anySolo||track.solo));
  const clips=audible.flatMap(track=>track.audioClips??[]);
  const lastAudioBeat=Math.max(0,...clips.map(clip=>clip.startBeat+
    (clip.sourceOutSec-clip.sourceInSec)*project.bpm/60));
  const endBeat=events.length?Math.max(projectLengthBeats(project),lastAudioBeat):lastAudioBeat;
  const seconds=endBeat*60/project.bpm+3.5;
  const frames=Math.ceil(seconds*sampleRate);
  const estimatedBytes=44+frames*2*(bits/8);
  const reason=![16,24].includes(bits)||![44100,48000].includes(sampleRate) ? 'Unsupported WAV format.' :
    (!events.length&&!clips.length)?'Add audible MIDI notes or audio clips before exporting.':
    events.length>MAX_EVENTS?'Too many note events for one offline render.':
    seconds>MAX_DURATION_SECONDS?'The project exceeds Huelith’s 8-minute offline WAV render limit.':
    frames*2*4>MAX_OFFLINE_BYTES||estimatedBytes>MAX_OFFLINE_BYTES?'The WAV exceeds the safe offline memory budget.':undefined;
  return {seconds,frames,estimatedBytes,audibleMidiEvents:events.length,audibleAudioClips:clips.length,
    supported:!reason,...(reason?{reason}:{})};
}

export function encodeMusicWav(audio: Pick<AudioBuffer, 'sampleRate' | 'numberOfChannels' | 'length' | 'getChannelData'>, bits: WavBits = 16, gain = 1): Uint8Array {
  const channels = 2;
  if (bits !== 16 && bits !== 24) throw new Error('WAV bit depth must be 16 or 24.');
  if (!Number.isFinite(gain) || gain <= 0 || gain > 100000) throw new Error('Invalid WAV gain.');
  if (audio.numberOfChannels < 1 || audio.length < 1) throw new Error('The offline render contains no samples.');
  if (!Number.isSafeInteger(audio.length) || audio.length * channels * (bits / 8) > MAX_OFFLINE_BYTES) throw new Error('WAV exceeds the safe export size.');
  const bytesPerSample = bits / 8;
  const bytesPerFrame = channels * bytesPerSample;
  const dataSize = audio.length * bytesPerFrame;
  const result = new Uint8Array(44 + dataSize);
  const view = new DataView(result.buffer);
  const ascii = (offset: number, text: string) => { for (let i = 0; i < text.length; i++) result[offset + i] = text.charCodeAt(i); };
  ascii(0, 'RIFF'); view.setUint32(4, dataSize + 36, true); ascii(8, 'WAVE');
  ascii(12, 'fmt '); view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); view.setUint16(22, channels, true);
  view.setUint32(24, audio.sampleRate, true); view.setUint32(28, audio.sampleRate * bytesPerFrame, true);
  view.setUint16(32, bytesPerFrame, true); view.setUint16(34, bits, true);
  ascii(36, 'data'); view.setUint32(40, dataSize, true);
  const left = audio.getChannelData(0);
  const right = audio.getChannelData(Math.min(1, audio.numberOfChannels - 1));
  let pos = 44;
  for (let i = 0; i < audio.length; i++) {
    for (let c = 0; c < 2; c++) {
      const raw = (c === 0 ? left[i] : right[i]) * gain;
      const value = Number.isFinite(raw) ? Math.max(-1, Math.min(1, raw)) : 0;
      if (bits === 16) {
        view.setInt16(pos, value < 0 ? Math.round(value * 32768) : Math.round(value * 32767), true);
        pos += 2;
      } else {
        const pcm = value < 0 ? Math.round(value * 8388608) : Math.round(value * 8388607);
        result[pos++] = pcm & 255;
        result[pos++] = (pcm >> 8) & 255;
        result[pos++] = (pcm >> 16) & 255;
      }
    }
  }
  return result;
}

export async function renderMusicWav(rawProject: MusicProject, options: MusicWavOptions): Promise<Uint8Array> {
  const project = ensureMusicProject(rawProject);
  if (![16, 24].includes(options.bits) || ![44100, 48000].includes(options.sampleRate)) throw new Error('Unsupported WAV export settings.');
  const budget=planMusicWav(project,options.bits,options.sampleRate);
  const events = midiEvents(project);
  const hasAudio = budget.audibleAudioClips>0;
  if (!events.length && !hasAudio) throw new Error('Add audible MIDI notes or audio clips before exporting.');
  if (events.length > MAX_EVENTS) throw new Error('Too many note events for one offline render. Divide the composition into shorter sections.');
  const needed = new Set(events.map(event => event.track.soundfont));
  const missing = [...needed].filter(id => !id || !getSoundFontBank(id));
  if (missing.length) throw new Error('One or more tracks reference SoundFonts that are not loaded. Import or relink every required SF2 before exporting.');
  // Plan and actual renderer share limits so the export dialog never promises a
  // file that the offline Web Audio budget will reject after allocating memory.
  if (!budget.supported) throw new Error(budget.reason);
  const frames=budget.frames;
  const OfflineCtor = globalThis.OfflineAudioContext;
  if (!OfflineCtor) throw new Error('The current WebView does not support offline audio rendering.');
  const context = new OfflineCtor(2, frames, options.sampleRate);
  const mixer = new MusicMixer(context, project);
  const engine = new SoundFontEngine(context, trackId => mixer.inputForTrack(trackId), Number.POSITIVE_INFINITY);
  const samples = new MusicSamplePlayer(context,trackId=>mixer.inputForTrack(trackId));
  try {
    await prepareMusicAudioAssets(project,context);
    for (const id of needed) engine.registerBank(id!, getSoundFontBank(id!)!);
    mixer.scheduleOfflineAutomation(0);
    let played = 0;
    for (const event of events) {
      const duration = (event.endBeat - event.absoluteBeat) * 60 / project.bpm;
      const when = event.absoluteBeat * 60 / project.bpm + 0.005;
      played += engine.playNote(event.track, event.pitch, event.velocity, when, duration);
      if (!played && engine.lastPlaybackError) throw new Error(engine.lastPlaybackError);
    }
    const audioScheduled=samples.scheduleOffline(project);
    if (!played && !audioScheduled) throw new Error('There are no playable MIDI notes or loaded audio samples in this composition.');
    const rendered = await context.startRendering();
    const measurement = analyzeMusicAudio(rendered);
    const mastering = project.mastering;
    const gain = mastering?.normalizeWav ? normalizationGain(measurement.peak,mastering.targetPeakDb) : 1;
    options.onAnalysis?.({inputPeakDb:toDb(measurement.peak),inputRmsDb:toDb(measurement.rms),
      appliedGainDb:toDb(gain),outputPeakDb:toDb(measurement.peak*gain)});
    return encodeMusicWav(rendered,options.bits,gain);
  } finally {
    samples.dispose();
    engine.dispose();
    mixer.dispose();
  }
}
