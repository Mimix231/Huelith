/** Standard MIDI File (SMF) type 0/1 parser and exporter. Notes and patterns are
 * stored in quarter-note beats. No external library or hidden MIDI dependencies. */
import { ensureMusicProject, newMusicProject, newMusicTrack, type MusicNote, type MusicProject, type MusicTrack } from './project';

const PPQ = 480;
const MAX_BYTES = 16 * 1024 * 1024;
const MAX_EVENTS = 250_000;
const enc = new TextEncoder();
const dec = new TextDecoder();
const u16 = (a: number[], n: number) => { a.push((n >>> 8) & 255, n & 255); };
const u32 = (a: number[], n: number) => { a.push((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255); };
const vlq = (n: number): number[] => {
  if (!Number.isSafeInteger(n) || n < 0 || n >= 0x10000000) throw new Error('Invalid MIDI delta time');
  const a = [n & 0x7f]; let value = n >>> 7;
  while (value) { a.unshift((value & 0x7f) | 0x80); value >>>= 7; }
  return a;
};
const encodeChunk = (id: string, data: number[]): number[] => {
  const out = [...enc.encode(id)]; u32(out, data.length); out.push(...data); return out;
};
const readU16 = (view: DataView, at: number) => view.getUint16(at, false);
const readU32 = (view: DataView, at: number) => view.getUint32(at, false);
const text = (input: Uint8Array) => dec.decode(input).replace(/\0/g, '').trim().slice(0, 120);
const noteId = () => crypto.randomUUID();

type MidiTrackParsed = { name: string; channel: number; program: number; bank: number; notes: MusicNote[] };
function readVlq(bytes: Uint8Array, cursor: { at: number }, end: number): number {
  let value = 0;
  for (let n = 0; n < 4; n++) {
    if (cursor.at >= end) throw new Error('Truncated MIDI variable-length value');
    const byte = bytes[cursor.at++]; value = (value << 7) | (byte & 0x7f);
    if (!(byte & 0x80)) return value;
  }
  throw new Error('MIDI variable-length value exceeds four bytes');
}
export function importMidi(bytes: Uint8Array, title = 'Imported MIDI'): MusicProject {
  if (bytes.length < 14 || bytes.length > MAX_BYTES) throw new Error('MIDI file has an invalid size');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (text(bytes.subarray(0, 4)) !== 'MThd') throw new Error('Not a Standard MIDI File');
  const headerLength = readU32(view, 4);
  if (headerLength < 6 || 8 + headerLength > bytes.length) throw new Error('Invalid MIDI header');
  const format = readU16(view, 8), trackCount = readU16(view, 10), division = readU16(view, 12);
  if (format > 1 || trackCount > 128 || trackCount < 1) throw new Error('Only MIDI type 0/1 with up to 128 tracks is supported');
  if ((division & 0x8000) || !division) throw new Error('SMPTE MIDI time division is not supported');
  let pos = 8 + headerLength, tempo = 500000, numerator = 4, denominator: 2 | 4 | 8 | 16 = 4, totalEvents = 0;
  const parsed: MidiTrackParsed[] = [];
  for (let ti = 0; ti < trackCount; ti++) {
    if (pos + 8 > bytes.length || text(bytes.subarray(pos, pos + 4)) !== 'MTrk') throw new Error('Missing MIDI track chunk');
    const size = readU32(view, pos + 4), end = pos + 8 + size;
    if (end > bytes.length) throw new Error('Truncated MIDI track');
    const cursor = { at: pos + 8 };
    let tick = 0, running = 0, name = `Track ${ti + 1}`;
    const channels = new Map<number, { program: number; bankMsb: number; bankLsb: number; notes: MusicNote[]; active: Map<string, { tick: number; velocity: number }[]> }>();
    const channelFor = (channel: number) => {
      let info = channels.get(channel);
      if (!info) { info = { program: 0, bankMsb: 0, bankLsb: 0, notes: [], active: new Map() }; channels.set(channel, info); }
      return info;
    };
    while (cursor.at < end) {
      if (++totalEvents > MAX_EVENTS) throw new Error('MIDI contains too many events');
      tick += readVlq(bytes, cursor, end);
      let status = bytes[cursor.at];
      if (status & 0x80) { cursor.at++; if (status < 0xf0) running = status; else running = 0; }
      else { if (!running) throw new Error('MIDI running status without preceding channel event'); status = running; }
      if (status === 0xff) {
        if (cursor.at >= end) throw new Error('Truncated MIDI meta event');
        const kind = bytes[cursor.at++], length = readVlq(bytes, cursor, end);
        if (length > end - cursor.at) throw new Error('Invalid MIDI meta event length');
        const payload = bytes.subarray(cursor.at, cursor.at + length);
        if (kind === 3 && payload.length) name = text(payload) || name;
        if (kind === 0x51 && length === 3 && ti === 0) tempo = (payload[0] << 16) | (payload[1] << 8) | payload[2];
        if (kind === 0x58 && length === 4 && ti === 0) {
          numerator = Math.max(1, Math.min(16, payload[0]));
          const denom = 2 ** payload[1]; denominator = ([2, 4, 8, 16] as number[]).includes(denom) ? denom as 2 | 4 | 8 | 16 : 4;
        }
        cursor.at += length;
        if (kind === 0x2f) break;
        continue;
      }
      if (status === 0xf0 || status === 0xf7) { const length = readVlq(bytes, cursor, end); if (length > end - cursor.at) throw new Error('Truncated MIDI SysEx'); cursor.at += length; continue; }
      const high = status & 0xf0, channel = status & 0x0f;
      if (high < 0x80 || high > 0xe0) throw new Error('Unsupported MIDI status byte');
      const dataLength = high === 0xc0 || high === 0xd0 ? 1 : 2;
      if (cursor.at + dataLength > end) throw new Error('Truncated MIDI channel event');
      const a = bytes[cursor.at++], b = dataLength === 2 ? bytes[cursor.at++] : 0;
      const info = channelFor(channel);
      if (high === 0xc0) info.program = a;
      if (high === 0xb0 && a === 0) info.bankMsb = b;
      if (high === 0xb0 && a === 32) info.bankLsb = b;
      if (high === 0x90 && b > 0) { const key = String(a), active = info.active.get(key) ?? []; active.push({ tick, velocity: b / 127 }); info.active.set(key, active); }
      if (high === 0x80 || (high === 0x90 && b === 0)) {
        const active = info.active.get(String(a)); const start = active?.shift();
        if (start) info.notes.push({ id: noteId(), pitch: a, beat: start.tick / division, length: Math.max(1 / 128, (tick - start.tick) / division), velocity: start.velocity });
      }
    }
    for (const [channel, info] of channels) {
      const bank = channel === 9 ? 128 : info.bankMsb * 128 + info.bankLsb;
      if (info.notes.length > 16_384) throw new Error('MIDI track exceeds the maximum of 16,384 notes');
      if (info.notes.length) parsed.push({ name: channels.size > 1 ? `${name} Ch${channel + 1}` : name, channel, program: info.program, bank, notes: info.notes });
    }
    pos = end;
  }
  const project = newMusicProject(title);
  const tracks: MusicTrack[] = parsed.slice(0, 128).map((entry, index) => {
    const track = newMusicTrack(entry.name, entry.channel === 9 ? 'drums' : 'soundfont', index);
    track.bank = entry.bank; track.preset = entry.program;
    const farthest = Math.max(4, ...entry.notes.map(note => note.beat + note.length));
    const bar = numerator * 4 / denominator;
    if (farthest > 1_000_000) throw new Error('MIDI track exceeds the maximum supported composition length');
    const length = Math.ceil(farthest / bar) * bar;
    track.patterns = [{ id: noteId(), name: entry.name || 'Imported Pattern', start: 0, length, notes: entry.notes.filter(note => note.beat + note.length <= length + 0.001) }];
    return track;
  });
  const result: MusicProject = { ...project, bpm: Math.max(20, Math.min(300, Math.round(60_000_000 / tempo))), timeSignature: { numerator, denominator }, tracks: tracks.length ? tracks : project.tracks };
  return ensureMusicProject(result);
}

type OutEvent = { tick: number; bytes: number[]; priority: number };
const makeTrack = (events: OutEvent[]) => {
  const sorted = events.slice().sort((a, b) => a.tick - b.tick || a.priority - b.priority);
  const content: number[] = []; let tick = 0;
  for (const event of sorted) { content.push(...vlq(event.tick - tick), ...event.bytes); tick = event.tick; }
  content.push(0, 0xff, 0x2f, 0); return encodeChunk('MTrk', content);
};
export function exportMidi(project: MusicProject): Uint8Array {
  const p = ensureMusicProject(project);
  const midiTracks=p.tracks.filter(track=>track.instrument!=='audio');
  if (midiTracks.filter(track => track.instrument !== 'drums').length > 15)
    throw new Error('MIDI export supports at most 15 pitched instrument tracks (one MIDI channel per instrument).');
  const drumKits = new Set(midiTracks.filter(track => track.instrument === 'drums').map(track => `${track.bank}:${track.preset}`));
  if (drumKits.size > 1) throw new Error('MIDI export cannot preserve multiple drum-kit presets on channel 10.');
  const chunks: number[] = [];
  const header: number[] = []; u16(header, 1); u16(header, midiTracks.length + 1); u16(header, PPQ);
  chunks.push(...encodeChunk('MThd', header));
  const tempo = Math.round(60_000_000 / p.bpm), denom = Math.log2(p.timeSignature.denominator);
  chunks.push(...makeTrack([{ tick: 0, bytes: [0xff, 0x51, 3, (tempo >>> 16) & 255, (tempo >>> 8) & 255, tempo & 255], priority: 0 }, { tick: 0, bytes: [0xff, 0x58, 4, p.timeSignature.numerator, denom, 24, 8], priority: 1 }]));
  let melodyChannel = 0;
  midiTracks.forEach(track => {
    const channel = track.instrument === 'drums' ? 9 : (melodyChannel < 9 ? melodyChannel : melodyChannel + 1);
    if (track.instrument !== 'drums') melodyChannel++;
    const events: OutEvent[] = [ { tick: 0, bytes: [0xc0 | channel, track.preset], priority: 0 } ];
    const trackName = [...enc.encode(track.name.slice(0, 80))]; events.push({ tick: 0, bytes: [0xff, 3, ...vlq(trackName.length), ...trackName], priority: -2 });
    if (track.bank !== 128) { events.push({ tick: 0, bytes: [0xb0 | channel, 0, (track.bank >> 7) & 127], priority: -1 }); events.push({ tick: 0, bytes: [0xb0 | channel, 32, track.bank & 127], priority: -1 }); }
    for (const pattern of track.patterns) for (const note of pattern.notes) {
      const start = Math.round((pattern.start + note.beat) * PPQ), end = Math.max(start + 1, Math.round((pattern.start + note.beat + note.length) * PPQ));
      events.push({ tick: start, bytes: [0x90 | channel, note.pitch, Math.max(1, Math.min(127, Math.round(note.velocity * 127)))], priority: 2 });
      events.push({ tick: end, bytes: [0x80 | channel, note.pitch, 0], priority: 1 });
    }
    chunks.push(...makeTrack(events));
  });
  if (chunks.length > MAX_BYTES) throw new Error('MIDI export exceeds maximum supported size');
  return new Uint8Array(chunks);
}
