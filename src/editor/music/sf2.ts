/** SoundFont 2 (.sf2) RIFF/Hydra reader for Huelith Music Studio.
 * Reads preset/instrument zones and uncompressed 16-bit PCM lazily. SF3 and SFZ
 * are intentionally not misidentified as SF2. Does not yet emulate modulators.
 */

export interface Sf2Preset { name: string; bank: number; preset: number; bagIndex: number }
export interface Sf2Sample {
  name: string; start: number; end: number; startLoop: number; endLoop: number;
  sampleRate: number; originalPitch: number; pitchCorrection: number;
  sampleLink: number; sampleType: number;
}
interface Sf2Instrument { name: string; bagIndex: number }
interface Chunk { offset: number; size: number }
interface Range { low: number; high: number }
export interface Sf2Region {
  sampleIndex: number; sample: Sf2Sample;
  start: number; end: number; loopStart: number; loopEnd: number;
  rootKey: number; tuneCents: number; scaleTuning: number; attenuationCb: number;
  pan: number; loopMode: number; exclusiveClass: number; key: Range; velocity: Range;
  attackSeconds: number; decaySeconds: number; sustainLevel: number; releaseSeconds: number;
  filterCutoffHz: number; filterResonanceCb: number;
}

export interface Sf2Bank {
  name: string;
  presets: Sf2Preset[];
  samples: Sf2Sample[];
  sampleCount: number;
  /** Returns playable instrument regions for the requested preset and MIDI note. */
  regions(bank: number, preset: number, pitch: number, velocity?: number): Sf2Region[];
  /** Extracts just one sample's PCM, rather than converting the whole bank. */
  samplePcm(sampleIndex: number): Float32Array;
}

const SF2_MIN_SIZE = 64;
const ALL_KEYS: Range = { low: 0, high: 127 };
const RANGE_KEY = 43, RANGE_VELOCITY = 44, INSTRUMENT = 41, SAMPLE_ID = 53;
const STRING_DECODER = new TextDecoder('latin1');
const signed = (n: number) => (n & 0x8000 ? n - 0x10000 : n);
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
const readName = (bytes: Uint8Array, offset: number, length: number) => STRING_DECODER.decode(bytes.subarray(offset, offset + length)).split('\0', 1)[0].trim();
const intersect = (a: Range, b: Range): Range => ({ low: Math.max(a.low, b.low), high: Math.min(a.high, b.high) });
const getRange = (generators: Map<number, number>, type: number): Range => {
  const value = generators.get(type);
  return value === undefined ? ALL_KEYS : { low: value & 255, high: value >> 8 };
};
const hasRange = (r: Range, pitch: number) => pitch >= r.low && pitch <= r.high;
const secondsFromTimecents = (tc: number) => tc <= -11950 ? 0 : Math.pow(2, tc / 1200);
const frequencyFromCents = (cents: number) => 8.176 * Math.pow(2, cents / 1200);

function readChunks(bytes: Uint8Array, view: DataView, start: number, end: number): Map<string, Chunk> {
  const chunks = new Map<string, Chunk>();
  let cursor = start;
  while (cursor + 8 <= end) {
    const id = readName(bytes, cursor, 4);
    const size = view.getUint32(cursor + 4, true);
    const offset = cursor + 8;
    if (size > end - offset) throw new Error(`Invalid SoundFont ${id} chunk length`);
    chunks.set(id, { offset, size });
    cursor = offset + size + (size & 1);
  }
  if (cursor > end + 1) throw new Error('Invalid SoundFont chunk padding');
  return chunks;
}
function readList(bytes: Uint8Array, view: DataView, list: Chunk): Map<string, Chunk> {
  if (list.size < 4) throw new Error('Invalid SoundFont LIST chunk');
  return readChunks(bytes, view, list.offset + 4, list.offset + list.size);
}
function table(chunk: Chunk | undefined, recordSize: number, name: string, minRecords = 1): { start: number; count: number } {
  if (!chunk || chunk.size % recordSize !== 0 || chunk.size / recordSize < minRecords)
    throw new Error(`SoundFont ${name} table is missing or malformed`);
  if (chunk.size / recordSize > 65536) throw new Error(`SoundFont ${name} table is too large`);
  return { start: chunk.offset, count: chunk.size / recordSize };
}
function readGenerators(view: DataView, chunk: Chunk, start: number, end: number): Map<number, number> {
  const result = new Map<number, number>();
  if (start > end || end * 4 > chunk.size) throw new Error('SoundFont generator zone out of range');
  for (let i = start; i < end; i++) {
    const op = view.getUint16(chunk.offset + i * 4, true);
    const amount = view.getUint16(chunk.offset + i * 4 + 2, true);
    result.set(op, amount);
  }
  return result;
}
function mergeGenerators(global: Map<number, number>, local: Map<number, number>) {
  return new Map<number, number>([...global, ...local]);
}
function addGenerator(inst: Map<number, number>, preset: Map<number, number>, op: number, def = 0) {
  return (inst.has(op) ? signed(inst.get(op)!) : def) + (preset.has(op) ? signed(preset.get(op)!) : 0);
}
function makeRegion(sampleIndex: number, sample: Sf2Sample, i: Map<number, number>, p: Map<number, number>, key: Range, velocity: Range, sampleCount: number): Sf2Region | null {
  const start = sample.start + addGenerator(i, p, 0) + addGenerator(i, p, 4) * 32768;
  const end = sample.end + addGenerator(i, p, 1) + addGenerator(i, p, 12) * 32768;
  const loopStart = sample.startLoop + addGenerator(i, p, 2) + addGenerator(i, p, 45) * 32768;
  const loopEnd = sample.endLoop + addGenerator(i, p, 3) + addGenerator(i, p, 50) * 32768;
  if (start < 0 || end > sampleCount || end <= start || sample.sampleRate <= 0 || (sample.sampleType & 0x8000)) return null;
  const originalRoot = i.has(58) ? i.get(58)! : sample.originalPitch;
  const rootKey = originalRoot <= 127 ? originalRoot : 60;
  const instSustain = addGenerator(i, p, 37);
  return {
    sampleIndex, sample, start, end,
    loopStart: clamp(loopStart, start, end), loopEnd: clamp(loopEnd, start, end),
    rootKey, tuneCents: addGenerator(i, p, 51) * 100 + addGenerator(i, p, 52) + sample.pitchCorrection,
    scaleTuning: clamp(addGenerator(i, p, 56, 100), 0, 1200),
    attenuationCb: clamp(addGenerator(i, p, 48), -100, 1440),
    pan: clamp(addGenerator(i, p, 17) / 500, -1, 1),
    loopMode: i.get(54) ?? 0,
    exclusiveClass: i.get(57) ?? 0,
    key, velocity,
    attackSeconds: clamp(secondsFromTimecents(addGenerator(i, p, 34, -12000)), 0, 15),
    decaySeconds: clamp(secondsFromTimecents(addGenerator(i, p, 36, -12000)), 0, 20),
    sustainLevel: clamp(Math.pow(10, -Math.max(0, instSustain) / 200), 0, 1),
    releaseSeconds: clamp(secondsFromTimecents(addGenerator(i, p, 38, -12000)), 0.015, 20),
    filterCutoffHz: clamp(frequencyFromCents(addGenerator(i, p, 8, 13500)), 40, 20000),
    filterResonanceCb: clamp(addGenerator(i, p, 9), 0, 960),
  };
}

/** Parse a SF2 bank from File / Tauri data. Metadata is parsed without eagerly decoding PCM. */
export function parseSoundFont(input: ArrayBuffer | Uint8Array): Sf2Bank {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength < SF2_MIN_SIZE)
    throw new Error('SoundFont is too small to contain a valid SF2 RIFF header');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (readName(bytes, 0, 4) !== 'RIFF' || readName(bytes, 8, 4) !== 'sfbk')
    throw new Error('Not an SF2 SoundFont (expected RIFF/sfbk)');
  const riffEnd = 8 + view.getUint32(4, true);
  if (riffEnd > bytes.byteLength) throw new Error('Truncated SF2 SoundFont');
  const lists = new Map<string, Chunk>();
  let cursor = 12;
  while (cursor + 12 <= riffEnd) {
    const id = readName(bytes, cursor, 4);
    const size = view.getUint32(cursor + 4, true);
    const offset = cursor + 8;
    if (size > riffEnd - offset) throw new Error('Invalid SoundFont LIST size');
    if (id === 'LIST') lists.set(readName(bytes, offset, 4), { offset, size });
    cursor = offset + size + (size & 1);
  }
  const sdta = lists.get('sdta'), pdta = lists.get('pdta');
  if (!sdta || !pdta) throw new Error('SoundFont is missing sample or instrument data');
  const sd = readList(bytes, view, sdta), pd = readList(bytes, view, pdta);
  const sampleData = sd.get('smpl');
  if (!sampleData || sampleData.size < 2 || sampleData.size % 2) throw new Error('SoundFont PCM sample data is missing');
  const sampleCount = sampleData.size / 2;
  const phdrT = table(pd.get('phdr'), 38, 'phdr', 2), pbagT = table(pd.get('pbag'), 4, 'pbag', 2);
  const instT = table(pd.get('inst'), 22, 'inst', 2), ibagT = table(pd.get('ibag'), 4, 'ibag', 2);
  table(pd.get('pgen'), 4, 'pgen', 1);
  table(pd.get('igen'), 4, 'igen', 1);
  const shdrT = table(pd.get('shdr'), 46, 'shdr', 2);
  const pgenChunk = pd.get('pgen')!, igenChunk = pd.get('igen')!;
  const phdrAll: Sf2Preset[] = [];
  for (let index = 0; index < phdrT.count; index++) {
    const offset = phdrT.start + index * 38;
    phdrAll.push({ name: readName(bytes, offset, 20), preset: view.getUint16(offset + 20, true), bank: view.getUint16(offset + 22, true), bagIndex: view.getUint16(offset + 24, true) });
  }
  const instAll: Sf2Instrument[] = [];
  for (let index = 0; index < instT.count; index++) {
    const offset = instT.start + index * 22;
    instAll.push({ name: readName(bytes, offset, 20), bagIndex: view.getUint16(offset + 20, true) });
  }
  const pbag = Array.from({ length: pbagT.count }, (_, i) => view.getUint16(pbagT.start + i * 4, true));
  const ibag = Array.from({ length: ibagT.count }, (_, i) => view.getUint16(ibagT.start + i * 4, true));
  const samples: Sf2Sample[] = [];
  for (let i = 0; i < shdrT.count - 1; i++) {
    const offset = shdrT.start + i * 46;
    const sample: Sf2Sample = {
      name: readName(bytes, offset, 20), start: view.getUint32(offset + 20, true), end: view.getUint32(offset + 24, true),
      startLoop: view.getUint32(offset + 28, true), endLoop: view.getUint32(offset + 32, true),
      sampleRate: view.getUint32(offset + 36, true), originalPitch: view.getUint8(offset + 40),
      pitchCorrection: view.getInt8(offset + 41), sampleLink: view.getUint16(offset + 42, true), sampleType: view.getUint16(offset + 44, true),
    };
    if (sample.end <= sample.start || sample.end > sampleCount) throw new Error(`Invalid SoundFont sample ${sample.name} boundaries`);
    samples.push(sample);
  }
  const sampleCache = new Map<number, Float32Array>();
  let cachedSamples = 0;
  const MAX_CACHED_SAMPLE_FLOATS = 16_000_000; // roughly 64 MiB

  const zonesOf = (begin: number, next: number, bags: number[], generatorChunk: Chunk, bagCount: number) => {
    if (begin > next || next >= bagCount) throw new Error('Invalid SoundFont bag index');
    const zones: Map<number, number>[] = [];
    for (let i = begin; i < next; i++) zones.push(readGenerators(view, generatorChunk, bags[i], bags[i + 1]));
    return zones;
  };
  const instZoneCache = new Map<number, { global: Map<number, number>; local: Map<number, number>[] }>();
  const instrumentZones = (index: number) => {
    let cached = instZoneCache.get(index);
    if (cached) return cached;
    const head = instAll[index], next = instAll[index + 1];
    if (!head || !next) throw new Error('Invalid SoundFont instrument index');
    const raw = zonesOf(head.bagIndex, next.bagIndex, ibag, igenChunk, ibagT.count);
    const global = raw.length && !raw[0].has(SAMPLE_ID) ? raw.shift()! : new Map<number, number>();
    cached = { global, local: raw.filter(zone => zone.has(SAMPLE_ID)) };
    instZoneCache.set(index, cached);
    return cached;
  };
  const bankName = lists.get('INFO') ? readName(bytes, readList(bytes, view, lists.get('INFO')!).get('INAM')?.offset ?? 0, Math.min(128, readList(bytes, view, lists.get('INFO')!).get('INAM')?.size ?? 0)) : '';
  return {
    name: bankName || 'Imported SoundFont', presets: phdrAll.slice(0, -1), samples, sampleCount,
    samplePcm(index) {
      const existing = sampleCache.get(index);
      if (existing) {
        sampleCache.delete(index);
        sampleCache.set(index, existing);
        return existing;
      }
      const sample = samples[index];
      if (!sample) throw new Error('Unknown SoundFont sample');
      const result = new Float32Array(sample.end - sample.start);
      const offset = sampleData.offset + sample.start * 2;
      for (let i = 0; i < result.length; i++) result[i] = view.getInt16(offset + i * 2, true) / 32768;
      if (result.length <= MAX_CACHED_SAMPLE_FLOATS) {
        while (cachedSamples + result.length > MAX_CACHED_SAMPLE_FLOATS && sampleCache.size) {
          const oldestIndex = sampleCache.keys().next().value as number;
          cachedSamples -= sampleCache.get(oldestIndex)!.length;
          sampleCache.delete(oldestIndex);
        }
        sampleCache.set(index, result);
        cachedSamples += result.length;
      }
      return result;
    },
    regions(bank, preset, pitch, velocity = 100) {
      if (!Number.isInteger(pitch) || pitch < 0 || pitch > 127) return [];
      const index = phdrAll.findIndex(p => p.bank === bank && p.preset === preset);
      if (index < 0 || index >= phdrAll.length - 1) return [];
      const raw = zonesOf(phdrAll[index].bagIndex, phdrAll[index + 1].bagIndex, pbag, pgenChunk, pbagT.count);
      const global = raw.length && !raw[0].has(INSTRUMENT) ? raw.shift()! : new Map<number, number>();
      const result: Sf2Region[] = [];
      for (const presetZone of raw) {
        const instId = presetZone.get(INSTRUMENT);
        if (instId === undefined) continue;
        const mergedPreset = mergeGenerators(global, presetZone);
        const presetKey = getRange(mergedPreset, RANGE_KEY), presetVel = getRange(mergedPreset, RANGE_VELOCITY);
        if (!hasRange(presetKey, pitch) || !hasRange(presetVel, velocity)) continue;
        const instrument = instrumentZones(instId);
        for (const instZone of instrument.local) {
          const mergedInst = mergeGenerators(instrument.global, instZone);
          const keyRange = intersect(presetKey, getRange(mergedInst, RANGE_KEY));
          const velocityRange = intersect(presetVel, getRange(mergedInst, RANGE_VELOCITY));
          if (!hasRange(keyRange, pitch) || !hasRange(velocityRange, velocity)) continue;
          const sampleId = mergedInst.get(SAMPLE_ID)!;
          const sample = samples[sampleId];
          if (!sample) continue;
          const region = makeRegion(sampleId, sample, mergedInst, mergedPreset, keyRange, velocityRange, sampleCount);
          if (region) result.push(region);
          if (result.length >= 32) return result;
        }
      }
      return result;
    },
  };
}
