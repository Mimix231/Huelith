import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import {
  Add, Audiotrack, AutoAwesome, DeleteOutline, Equalizer, GraphicEq, LibraryMusic,
  Loop as LoopIcon, Piano, PlayArrow, Pause, Stop, Search, SettingsInputComponent,
  QueueMusic, Tune, Waves, Upload, SaveRounded, ContentCopy, RadioButtonChecked,
  FiberManualRecord, PianoOutlined, Album, DragIndicator, OpenInFull, CloseFullscreen, FileOpen, SaveAlt, ViewQuilt, DeleteForever,
} from '@mui/icons-material';
import {
  addMusicPattern, beatsPerBar, dbFromLinearSend, ensureMusicProject, enrichMusicTrack, findPresetName, moveMusicPattern, newMusicTrack, projectLengthBeats, setMusicNotes, DEFAULT_MASTERING, DEFAULT_AUX,
  type MusicInsertType, type MusicPattern, type MusicNote, type MusicPresetRef, type MusicProject, type MusicSoundFontLibrary, type MusicTrack, type MusicAudioAsset, type MusicAudioClip,
} from '../editor/music/project';
import { flattenPresets, INSERT_EFFECT_TYPES, MUSIC_BROWSER_PANES, type MusicBrowserPane } from '../editor/music/catalog';
import { SoundFontEngine } from '../editor/music/soundfont-engine';
import { MusicMixer } from '../editor/music/mixer';
import { renderMusicWav, encodeMusicWav, planMusicWav, type WavBits, type WavSampleRate } from '../editor/music/wav-export';
import { saveBytes } from '../editor/files';
import { editMusicNote, toggleDrumStep, type NoteDragSnapshot, type NoteEdit } from '../editor/music/editing';
import { importMidi, exportMidi } from '../editor/music/midi';
import { useMusicDock, useMusicPanelVisibility, type MusicPanelId } from './music/useMusicDock';
import { useMusicPanelLayout } from './music/useMusicPanelLayout';
import InstrumentBrowser from './music/InstrumentBrowser';
import MixerProcessingPanel from './music/MixerProcessingPanel';
import { MUSIC_SCALE_STEPS, MUSIC_CHORD_INTERVALS, quantizeSelectedNotes, transposeSelectedNotes, scaleSelectedNotes,
  velocitySelectedNotes, copySelectedNotes, pasteSelectedNotes, duplicateSelectedNotes, deleteSelectedNotes,
  insertChordNotes, arpeggiateSelectedNotes, moveSelectedNotes, type MusicScale, type MusicChord,
  type ArpeggioDirection, type MusicNoteClipboard } from '../editor/music/composition';
import { MusicTransport } from '../editor/music/transport';
import { MusicSamplePlayer } from '../editor/music/sample-player';
import { inspectMusicProjectMedia, type MusicHealthReport } from '../editor/music/project-health';
import { importMusicAudioFile, importDesktopMusicAudio, prepareMusicAudioAssets,
  relinkMusicAudioFile, loadMusicAudioAsset } from '../editor/music/audio-assets';
import { newAudioClip, moveAudioClip, trimAudioClip, fadeAudioClip, splitAudioClip, waveformPath, clipWaveformPeaks } from '../editor/music/audio-editing';
import { startMicrophoneRecording, MAX_RECORD_SECONDS, type MusicMicrophoneRecording } from '../editor/music/recording';
import {
  getLoadedSoundFontIds, getSoundFontBank, importDesktopSoundFont,
  importSoundFontFile, isSoundFontAvailable, restoreSoundFontLibrary,
} from '../editor/music/soundfonts';
import './MusicWorkspace.css';

type Props = { project: MusicProject; onChange: (next: MusicProject) => void; onSendToVideo?: (project: MusicProject) => Promise<void>; onSaveAs?: () => Promise<boolean> };
type Mode = 'Arrange' | 'Piano Roll' | 'Mixer' | 'Sound Design';
type InspectorTab = 'track' | 'clip';

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const PIANO_KEYS = Array.from({ length: 88 }, (_, i) => 108 - i);
const DRUM_KEYS = [{ pitch: 36, name: 'Kick' }, { pitch: 38, name: 'Snare' }, { pitch: 42, name: 'Closed Hat' }, { pitch: 46, name: 'Open Hat' }, { pitch: 49, name: 'Crash' }];
const SNAP_OPTIONS = [0.0625, 0.125, 0.25, 0.5, 1, 2, 4] as const;
const EFFECT_LABELS: Record<MusicInsertType, string> = { eq: 'EQ', reverb: 'Reverb', chorus: 'Chorus', delay: 'Delay', compressor: 'Compressor', limiter: 'Limiter' };
const ICON_BY_PANE: Record<MusicBrowserPane, typeof LibraryMusic> = {
  library: LibraryMusic,
  instruments: PianoOutlined,
  soundfonts: Album,
  loops: LoopIcon,
  samples: Waves,
  presets: AutoAwesome,
};
const clock = (seconds: number) => `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(Math.floor(seconds % 60)).padStart(2, '0')}.${String(Math.floor((seconds % 1) * 1000)).padStart(3, '0')}`;
const pitchName = (pitch: number) => `${NOTE_NAMES[pitch % 12]}${Math.floor(pitch / 12) - 1}`;
const isBlackKey = (pitch: number) => pitchName(pitch).includes('#');
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const fmtBars = (beats: number, bar: number) => `${(beats / bar).toFixed(2).replace(/\.00$/, '')} bars`;

export default function MusicWorkspace({ project: rawProject, onChange, onSendToVideo, onSaveAs }: Props) {
  const project = useMemo(() => ensureMusicProject(rawProject), [rawProject]);
  const [mode, setMode] = useState<Mode>('Arrange');
  const [browserPane, setBrowserPane] = useState<MusicBrowserPane>('soundfonts');
  const [showCompositionTools, setShowCompositionTools] = useState(false);
  const [filter, setFilter] = useState('');
  const [selectedTrackId, setSelectedTrackId] = useState(project.tracks[0]?.id ?? '');
  const [selectedPatternId, setSelectedPatternId] = useState(project.tracks[0]?.patterns[0]?.id ?? '');
  const [selectedAudioClipId,setSelectedAudioClipId]=useState('');
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('track');
  const [playing, setPlaying] = useState(false);
  const [beat, setBeat] = useState(0);
  const [snap, setSnap] = useState<(typeof SNAP_OPTIONS)[number]>(0.25);
  const [pxBeat, setPxBeat] = useState(42);
  const [wavePhase, setWavePhase] = useState(0);
  const [, setSelectedNoteId] = useState('');
  const [selectedNoteIds, setSelectedNoteIds] = useState<string[]>([]);
  const [scaleRoot, setScaleRoot] = useState(0);
  const [scaleMode, setScaleMode] = useState<MusicScale>('major');
  const [chordKind, setChordKind] = useState<MusicChord>('major');
  const [chordOctave, setChordOctave] = useState(4);
  const [arpeggioDirection, setArpeggioDirection] = useState<ArpeggioDirection>('up');
  const [arpCycles, setArpCycles] = useState(2);
  const [arpGate, setArpGate] = useState(80);
  const [quantizeStrength, setQuantizeStrength] = useState(100);
  const noteClipboard = useRef<MusicNoteClipboard>({ notes: [], span: 0 });
  const [panelsMenuOpen, setPanelsMenuOpen] = useState(false);
  const [hiddenPanels, setHiddenPanels] = useMusicPanelVisibility(rawProject.id);
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const pianoBodyRef = useRef<HTMLDivElement | null>(null);
  const centerPanelRef = useRef<HTMLElement | null>(null);
  const midiImportInputRef = useRef<HTMLInputElement | null>(null);
  const audioFileInputRef=useRef<HTMLInputElement|null>(null);
  const audioRelinkTargetRef=useRef<MusicAudioAsset|null>(null);
  const dock = useMusicDock(rawProject.id, workspaceRef);
  const sizes = useMusicPanelLayout(rawProject.id, workspaceRef, centerPanelRef);
  const projectForDrag = useRef(project);
  projectForDrag.current = project;
  const projectRefForAudio = useRef(project);
  projectRefForAudio.current = project;
  type NoteGesture = { trackId: string; patternId: string; noteId: string; startX: number; startY: number; mode: NoteEdit; origin: NoteDragSnapshot; length: number; ids: string[]; noteOrigins: Map<string, MusicNote> };
  type PatternGesture = { trackId: string; patternId: string; startX: number; mode: 'move' | 'resize'; originStart: number; originLength: number; minLength: number };
  const patternGesture = useRef<PatternGesture | null>(null);
  const noteGesture = useRef<NoteGesture | null>(null);
  const editingHistory = useRef<{past: MusicProject[]; future: MusicProject[]}>({past:[],future:[]});
  const lastHistoryGesture = useRef<string | null>(null);
  const activeMixerGesture = useRef<string | null>(null);
  const seekGesture = useRef<{ wasPlaying: boolean; element: HTMLElement } | null>(null);
  const transportRef = useRef<MusicTransport | null>(null);
  const engineRef = useRef<SoundFontEngine | null>(null);
  const contextRef = useRef<AudioContext | null>(null);
  const [loadedSoundFonts, setLoadedSoundFonts] = useState<string[]>(() => getLoadedSoundFontIds());
  const [importingSoundFont, setImportingSoundFont] = useState(false);
  const [audioBusy,setAudioBusy]=useState(false);
  const [recording,setRecording]=useState(false);
  const [recordingSeconds,setRecordingSeconds]=useState(0);
  const audioRecorderRef=useRef<MusicMicrophoneRecording|null>(null);
  const recordingStartBeatRef=useRef(0);
  const recordingTrackRef=useRef('');
  const recordingTimerRef=useRef<ReturnType<typeof setInterval>|null>(null);
  const [soundFontMessage, setSoundFontMessage] = useState('');
  const [cacheWarning, setCacheWarning] = useState('');
  const [mediaHealth,setMediaHealth]=useState<MusicHealthReport|null>(null);
  const [checkingMedia,setCheckingMedia]=useState(false);
  const mediaReviewGeneration=useRef(0);
  const [showSoundFontChooser, setShowSoundFontChooser] = useState(false);
  const [showWavDialog, setShowWavDialog] = useState(false);
  const [wavBits, setWavBits] = useState<WavBits>(24);
  const [wavRate, setWavRate] = useState<WavSampleRate>(48000);
  // Avoid flattening the MIDI arrangement on every mixer slider move when the
  // WAV dialog is closed. The calculation is only needed for export preflight.
  const wavBudget=useMemo(()=>showWavDialog?planMusicWav(project,wavBits,wavRate):null,
    [showWavDialog,project,wavBits,wavRate]);
  const [exportingWav, setExportingWav] = useState(false);
  const [sendingToVideo, setSendingToVideo] = useState(false);
  const [meterLevels, setMeterLevels] = useState<Record<string, number>>({});
  const [meterPeaks,setMeterPeaks]=useState<Record<string,number>>({});
  const lastMeterFrame=useRef(0);
  const mixerRef = useRef<MusicMixer | null>(null);
  const samplePlayerRef=useRef<MusicSamplePlayer|null>(null);
  const transportStructureRef = useRef('');
  const transportSliderDragRef = useRef<{ wasPlaying: boolean } | null>(null);
  const attemptedBankRestores = useRef(new Set<string>());
  const relinkTargetRef = useRef<MusicSoundFontLibrary | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const requiredAudioSignature=JSON.stringify([
    ...(project.audioAssets??[]).map(asset=>`${asset.id}:${asset.source}`),
    ...project.tracks.flatMap(track=>(track.audioClips??[]).map(clip=>clip.assetId))]);
  const structuralSignature = (value: MusicProject) => JSON.stringify({
    bpm: value.bpm, loop: value.loop, meter: value.timeSignature,
    tracks: value.tracks.map(track => ({ id: track.id, instrument: track.instrument,
      soundfont: track.soundfont, bank: track.bank, preset: track.preset, envelope: track.envelope,
      filter: track.filter, patterns: track.patterns, audioClips: track.audioClips })),
  });
  useEffect(() => {
    const transport = transportRef.current;
    if (transport) {
      const nextSignature = structuralSignature(project);
      if (nextSignature !== transportStructureRef.current) {
        transportStructureRef.current = nextSignature;
        transport.setProject(project);
      } else transport.updateMixControls(project);
    }
    mixerRef.current?.sync(project, transport?.positionBeat ?? beat);
  }, [project]);
  // Media decodes are tied to asset references, never to fader moves, effect
  // tweaks, note drags, or ordinary component renders.
  useEffect(()=>{
    const context=contextRef.current;
    if(!context)return;
    void prepareMusicAudioAssets(projectRefForAudio.current,context)
      .catch(error=>setSoundFontMessage(`Audio asset unavailable: ${error instanceof Error?error.message:String(error)}`));
  },[requiredAudioSignature]);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      for (const library of project.soundfonts ?? []) {
        if (!library.imported || isSoundFontAvailable(library.id) || attemptedBankRestores.current.has(library.id)) continue;
        attemptedBankRestores.current.add(library.id);
        try {
          const bank = await restoreSoundFontLibrary(library);
          if (cancelled) return;
          if (bank) {
            engineRef.current?.registerBank(library.id, bank);
            setLoadedSoundFonts(getLoadedSoundFontIds());
          }
        } catch { /* Let the UI show the unavailable bank, not a fake preset. */ }
      }
    })();
    return () => { cancelled = true; };
  }, [project.soundfonts]);
  useEffect(() => {
    const raw = JSON.stringify(rawProject);
    const normalized = JSON.stringify(project);
    if (raw !== normalized) onChange(project);
  }, [project, rawProject, onChange]);
  useEffect(() => {
    if (!project.tracks.some(track => track.id === selectedTrackId)) {
      setSelectedTrackId(project.tracks[0]?.id ?? '');
      setSelectedPatternId(project.tracks[0]?.patterns[0]?.id ?? '');
    }
  }, [project.tracks, selectedTrackId]);

  const selectedTrack = project.tracks.find(track => track.id === selectedTrackId) ?? project.tracks[0];
  const selectedPattern = selectedTrack?.patterns.find(pattern => pattern.id === selectedPatternId) ?? selectedTrack?.patterns[0];
  const selectedAudioClip=selectedTrack?.audioClips?.find(clip=>clip.id===selectedAudioClipId)
    ?? selectedTrack?.audioClips?.[0];
  const selectedAudioAsset=project.audioAssets?.find(asset=>asset.id===selectedAudioClip?.assetId);
  useEffect(() => {
    const body = pianoBodyRef.current;
    if (!body || !selectedPattern) return;
    const highest = Math.max(72, ...selectedPattern.notes.map(note => note.pitch));
    body.scrollTop = Math.max(0, (108 - Math.min(108, highest + 6)) * 20);
  }, [selectedPattern?.id, selectedTrack?.id, mode]);
  const selectedLibraryId = selectedTrack?.soundfont ?? project.soundfonts?.[0]?.id ?? '';
  const selectedLibrary = project.soundfonts?.find(font => font.id === selectedLibraryId) ?? project.soundfonts?.[0];
  const allPresets = useMemo(() => flattenPresets(project.soundfonts), [project.soundfonts]);
  const bar = beatsPerBar(project);
  const duration = Math.max(projectLengthBeats(project), 32);
  const bars = Math.min(180, Math.max(8, Math.ceil(duration / bar) + 2));
  const visibleBeats = bars * bar;
  const gridWidth = visibleBeats * pxBeat;
  const maxBeat = projectLengthBeats(project);
  const isPanelShown = (id: MusicPanelId) => !hiddenPanels.includes(id) || Boolean(dock.floating[id]);
  const currentNoteCount = selectedPattern?.notes.length ?? 0;

  const update = useCallback((next: MusicProject) => {
    // Consecutive pointer-move updates belong to one undoable editing gesture.
    // Store immutable project snapshots, never copies of the huge SF2 sample data.
    const gesture = noteGesture.current ? `note:${noteGesture.current.noteId}` :
      patternGesture.current ? `pattern:${patternGesture.current.patternId}` : activeMixerGesture.current;
    if (gesture===null || gesture!==lastHistoryGesture.current) {
      editingHistory.current.past.push(projectForDrag.current);
      if(editingHistory.current.past.length>60)editingHistory.current.past.shift();
      editingHistory.current.future=[];
    }
    lastHistoryGesture.current=gesture;
    mediaReviewGeneration.current++;
    setMediaHealth(null);
    onChange({ ...next, updatedAt: new Date().toISOString() });
  }, [onChange]);
  const undoMusic = () => {
    const prior=editingHistory.current.past.pop();if(!prior)return;
    editingHistory.current.future.push(projectForDrag.current);
    onChange(prior);lastHistoryGesture.current=null;
  };
  const redoMusic = () => {
    const next=editingHistory.current.future.pop();if(!next)return;
    editingHistory.current.past.push(projectForDrag.current);
    onChange(next);lastHistoryGesture.current=null;
  };
  useEffect(()=>{editingHistory.current={past:[],future:[]};lastHistoryGesture.current=null;activeMixerGesture.current=null;},[rawProject.id]);
  const beginMixerGesture = (id:string) => {activeMixerGesture.current=`mix:${id}`;};
  const finishMixerGesture = () => {activeMixerGesture.current=null;lastHistoryGesture.current=null;};
  const updateTrack = useCallback((trackId: string, patch: Partial<MusicTrack>) => {
    update({ ...project, tracks: project.tracks.map((track, index) => track.id === trackId ? enrichMusicTrack({ ...track, ...patch }, index) : track) });
  }, [project, update]);
  const updatePattern = useCallback((patch: Partial<MusicPattern>) => {
    if (!selectedTrack || !selectedPattern) return;
    update({
      ...project,
      tracks: project.tracks.map(track => track.id !== selectedTrack.id ? track : {
        ...track,
        patterns: track.patterns.map(pattern => pattern.id === selectedPattern.id ? { ...pattern, ...patch } : pattern),
      }),
    });
  }, [project, selectedPattern, selectedTrack, update]);
  const choosePattern = useCallback((trackId: string, patternId: string) => {
    setSelectedTrackId(trackId);
    setSelectedPatternId(patternId);
    setSelectedNoteId('');
    setSelectedNoteIds([]);
    setInspectorTab('clip');
  }, []);
  const createPatternAt = useCallback((trackId: string, atBeat: number) => {
    const nextProject = addMusicPattern(project, trackId, atBeat);
    const created = nextProject.tracks.find(track => track.id === trackId)?.patterns.at(-1);
    update(nextProject);
    if (created) choosePattern(trackId, created.id);
  }, [choosePattern, project, update]);
  const panelCommands = (id: MusicPanelId) => <div className="hm15-panel-commands">
    <button aria-label={`Drag ${id} panel`} className="hm15-drag-handle" title="Drag to float or move panel"
      onPointerDown={event => {
        const anchor = event.currentTarget.closest('.hm14-panel,.hm14-sidebar') as HTMLElement | null;
        if (anchor) dock.startPointerDrag(id, event, 'move', anchor);
      }}><DragIndicator fontSize="small" /></button>
    <button aria-label={dock.floating[id] ? `Dock ${id} panel` : `Float ${id} panel`}
      onClick={event => {
        const anchor = event.currentTarget.closest('.hm14-panel,.hm14-sidebar') as HTMLElement | null;
        if (dock.floating[id]) dock.dockPanel(id);
        else dock.floatPanel(id, anchor ?? undefined);
      }}>{dock.floating[id] ? <CloseFullscreen fontSize="small" /> : <OpenInFull fontSize="small" />}</button>
    {dock.floating[id] && <button aria-label={`Resize ${id} panel`} title="Drag to resize" className="hm15-resize-handle" onPointerDown={event => { const anchor = event.currentTarget.closest('.hm14-panel,.hm14-sidebar') as HTMLElement | null; if (anchor) dock.startPointerDrag(id, event, 'resize', anchor); }}><OpenInFull fontSize="small"/></button>}
    <button aria-label={`Hide ${id} panel`} title="Hide panel" onClick={() => { dock.dockPanel(id); setHiddenPanels(value => [...new Set([...value, id])]); }}><DeleteForever fontSize="small" /></button>
  </div>;
  const floatStyle = (id: MusicPanelId): CSSProperties | undefined => dock.panelStyle(id);
  const panelClasses = (id: MusicPanelId, name: string) => `${name}${dock.floating[id] ? ' hm15-floating-panel' : ''}`;
  const seekTo = (targetBeat: number) => {
    const next = clamp(targetBeat, 0, maxBeat);
    setBeat(next);
    if (!seekGesture.current && !transportSliderDragRef.current) transportRef.current?.seek(next);
  };
  const startSliderScrub = (event: ReactPointerEvent<HTMLInputElement>) => {
    if (event.button !== 0) return;
    transportSliderDragRef.current = { wasPlaying: transportRef.current?.isPlaying ?? playing };
    transportRef.current?.pause();
    setPlaying(false);
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* native slider capture */ }
  };
  const finishSliderScrub = (event: ReactPointerEvent<HTMLInputElement>) => {
    const gesture = transportSliderDragRef.current;
    if (!gesture) return;
    transportSliderDragRef.current = null;
    const finalBeat = clamp(Number(event.currentTarget.value), 0, maxBeat);
    setBeat(finalBeat);
    transportRef.current?.seek(finalBeat);
    if (gesture.wasPlaying) { transportRef.current?.play(finalBeat); setPlaying(true); }
    try { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); } catch { /* capture already lost */ }
  };
  const rulerBeat = (element: HTMLElement, clientX: number) => {
    const rect = element.getBoundingClientRect();
    return clamp((clientX - rect.left) / pxBeat, 0, maxBeat);
  };
  const beginScrub = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const element = event.currentTarget;
    seekGesture.current = { wasPlaying: playing, element };
    if (playing) { transportRef.current?.pause(); setPlaying(false); }
    element.setPointerCapture(event.pointerId);
    seekTo(rulerBeat(element, event.clientX));
  };
  const continueScrub = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!seekGesture.current) return;
    seekTo(rulerBeat(seekGesture.current.element, event.clientX));
  };
  const finishScrub = (event: ReactPointerEvent<HTMLDivElement>) => {
    const gesture = seekGesture.current;
    if (!gesture) return;
    const next = rulerBeat(gesture.element, event.clientX);
    seekGesture.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    seekTo(next);
    if (gesture.wasPlaying) { transportRef.current?.play(next); setPlaying(true); }
  };
  const selectedNoteSet=useMemo(()=>new Set(selectedNoteIds),[selectedNoteIds]);
  const activeNoteIds = (selectedPattern?.notes ?? []).filter(note => selectedNoteSet.has(note.id)).map(note => note.id);
  const commitNotes = (notes: MusicNote[], nextSelection = activeNoteIds) => {
    if (!selectedTrack || !selectedPattern) return;
    update(setMusicNotes(project, selectedTrack.id, selectedPattern.id, notes));
    setSelectedNoteIds(nextSelection);
    setSelectedNoteId(nextSelection.at(-1) ?? '');
  };
  const applyComposition = (run: (pattern: MusicPattern) => MusicPattern) => {
    if (!selectedPattern || !selectedTrack || !activeNoteIds.length) return;
    commitNotes(run(selectedPattern).notes);
  };
  const copyNotes = () => {
    if (!selectedPattern || !activeNoteIds.length) return;
    noteClipboard.current = copySelectedNotes(selectedPattern, activeNoteIds);
    setSoundFontMessage(`${activeNoteIds.length} MIDI note${activeNoteIds.length === 1 ? '' : 's'} copied.`);
  };
  const pasteNotes = () => {
    if (!selectedPattern) return;
    try {
      const at = Math.max(0, Math.min(selectedPattern.length, Math.round((beat - selectedPattern.start) / snap) * snap));
      const added = pasteSelectedNotes(selectedPattern, noteClipboard.current, at, () => crypto.randomUUID());
      if (added.ids.length) commitNotes(added.pattern.notes, added.ids);
    } catch (err) { setSoundFontMessage(`Paste failed: ${err instanceof Error ? err.message : String(err)}`); }
  };
  const insertChord = () => {
    if (!selectedPattern) return;
    try {
      const at = Math.min(Math.max(0,Math.round((beat-selectedPattern.start)/snap)*snap),selectedPattern.length-snap);
      const chord = insertChordNotes(selectedPattern, (chordOctave + 1) * 12 + scaleRoot, chordKind, at, Math.min(1,selectedPattern.length-at), .85, () => crypto.randomUUID());
      commitNotes(chord.pattern.notes, chord.ids);
    } catch (err) { setSoundFontMessage(`Chord insertion failed: ${err instanceof Error ? err.message : String(err)}`); }
  };
  const insertArpeggio = () => {
    if (!selectedPattern || !activeNoteIds.length) return;
    try {
      const arp=arpeggiateSelectedNotes(selectedPattern,activeNoteIds,snap,arpGate/100,arpCycles,arpeggioDirection,()=>crypto.randomUUID());
      commitNotes(arp.pattern.notes,arp.ids);
    } catch (err) { setSoundFontMessage(`Arpeggiator failed: ${err instanceof Error ? err.message : String(err)}`); }
  };
  const beginNoteGesture = (event: ReactPointerEvent<HTMLElement>, note: MusicNote, edit: NoteEdit) => {
    if (!selectedTrack || !selectedPattern || event.button !== 0) return;
    event.preventDefault(); event.stopPropagation();
    if (event.shiftKey || event.ctrlKey || event.metaKey) {
      const next = selectedNoteSet.has(note.id) ? selectedNoteIds.filter(id => id !== note.id) : [...selectedNoteIds,note.id];
      setSelectedNoteIds(next);setSelectedNoteId(next.at(-1)??'');return;
    }
    const ids = edit === 'move' && selectedNoteSet.has(note.id) ? activeNoteIds : [note.id];
    noteGesture.current = {
      trackId: selectedTrack.id, patternId: selectedPattern.id, noteId: note.id,ids,
      noteOrigins:new Map(selectedPattern.notes.filter(item=>ids.includes(item.id)).map(item=>[item.id,{...item}])),
      startX: event.clientX, startY: event.clientY, mode: edit,
      origin: { beat: note.beat, length: note.length, pitch: note.pitch, velocity: note.velocity },
      length: selectedPattern.length,
    };
    setSelectedNoteIds(ids);
    setSelectedNoteId(note.id);
  };
  const beginPatternGesture = (event: ReactPointerEvent<HTMLElement>, trackId: string, pattern: MusicPattern, mode: 'move' | 'resize') => {
    if (event.button !== 0) return;
    event.preventDefault(); event.stopPropagation();
    patternGesture.current = {
      trackId, patternId: pattern.id, mode, startX: event.clientX,
      originStart: pattern.start, originLength: pattern.length,
      minLength: Math.max(snap, ...pattern.notes.map(note => note.beat + note.length)),
    };
    choosePattern(trackId, pattern.id);
  };
  useEffect(() => {
    const move = (event: PointerEvent) => {
      const gesture = patternGesture.current;
      if (!gesture) return;
      const p = projectForDrag.current;
      const originalTrack = p.tracks.find(track => track.id === gesture.trackId);
      const pattern = originalTrack?.patterns.find(item => item.id === gesture.patternId);
      if (!originalTrack || !pattern) return;
      const delta = (event.clientX - gesture.startX) / pxBeat;
      const nextStart = gesture.mode === 'move' ? Math.max(0, Math.round((gesture.originStart + delta) / snap) * snap) : pattern.start;
      const nextLength = gesture.mode === 'resize' ? Math.max(gesture.minLength, Math.round((gesture.originLength + delta) / snap) * snap) : pattern.length;
      if (nextStart === pattern.start && nextLength === pattern.length) return;
      update({ ...p, tracks: p.tracks.map(track => track.id !== gesture.trackId ? track : {
        ...track, patterns: track.patterns.map(item => item.id !== gesture.patternId ? item : {
          ...item, start: Math.min(1_000_000, nextStart), length: Math.min(1_000_000, nextLength),
        }),
      }) });
    };
    const end = () => { patternGesture.current = null;lastHistoryGesture.current=null; };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', end); window.addEventListener('pointercancel', end);
    return () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end); };
  }, [snap, update, pxBeat]);
  const setNoteAction = (action: 'delete' | 'duplicate') => {
    if (!selectedPattern || !activeNoteIds.length) return;
    if (action === 'delete') commitNotes(deleteSelectedNotes(selectedPattern,activeNoteIds).notes,[]);
    else {
      try {
        const added=duplicateSelectedNotes(selectedPattern,activeNoteIds,snap,()=>crypto.randomUUID());
        commitNotes(added.pattern.notes,added.ids);
      } catch (err) { setSoundFontMessage(`Duplicate failed: ${err instanceof Error ? err.message : String(err)}`); }
    }
  };
  useEffect(() => {
    const move = (event: PointerEvent) => {
      const gesture = noteGesture.current;
      if (!gesture) return;
      const p = projectForDrag.current;
      const track = p.tracks.find(t => t.id === gesture.trackId);
      const pattern = track?.patterns.find(item => item.id === gesture.patternId);
      const note = pattern?.notes.find(item => item.id === gesture.noteId);
      if (!track || !pattern || !note) return;
      if (gesture.mode === 'move' && gesture.ids.length > 1) {
        const next = moveSelectedNotes(pattern,gesture.ids,gesture.noteOrigins,
          (event.clientX-gesture.startX)/pxBeat,(gesture.startY-event.clientY)/20,snap);
        if (next.notes.every((item,index)=>item.beat===pattern.notes[index].beat && item.pitch===pattern.notes[index].pitch)) return;
        update(setMusicNotes(p,gesture.trackId,gesture.patternId,next.notes));
      } else {
        const next = editMusicNote(note, gesture.mode, gesture.origin, (event.clientX - gesture.startX) / pxBeat,
          (gesture.startY - event.clientY) / 20, (gesture.startY - event.clientY) / 48, gesture.length, snap);
        if (next.beat === note.beat && next.length === note.length && next.pitch === note.pitch && next.velocity === note.velocity) return;
        update(setMusicNotes(p, gesture.trackId, gesture.patternId, pattern.notes.map(item => item.id === gesture.noteId ? next : item)));
      }
    };
    const end = () => { noteGesture.current = null;lastHistoryGesture.current=null; };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', end); window.addEventListener('pointercancel', end);
    return () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end); };
  }, [snap, update, pxBeat]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!workspaceRef.current?.contains(event.target as Node)) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('input,select,textarea,[contenteditable="true"]')) return;
      const mod = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();
      if (mod && key === 'z') {event.preventDefault();if(event.shiftKey)redoMusic();else undoMusic();}
      else if (mod && key === 'y') {event.preventDefault();redoMusic();}
      else if (selectedPattern && mod && key === 'a') { event.preventDefault(); const ids=selectedPattern.notes.map(note=>note.id);setSelectedNoteIds(ids);setSelectedNoteId(ids.at(-1)??''); }
      else if (selectedPattern && mod && key === 'c') { event.preventDefault();copyNotes(); }
      else if (selectedPattern && mod && key === 'v') { event.preventDefault();pasteNotes(); }
      else if (selectedPattern && mod && key === 'x') { event.preventDefault();copyNotes();setNoteAction('delete'); }
      else if (selectedPattern && mod && key === 'd') { event.preventDefault();setNoteAction('duplicate'); }
      else if ((event.key === 'Delete' || event.key === 'Backspace') && activeNoteIds.length) { event.preventDefault();setNoteAction('delete'); }
      else if (event.key === 'Escape') { setSelectedNoteIds([]);setSelectedNoteId(''); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  const importMidiFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const imported = importMidi(new Uint8Array(await file.arrayBuffer()), file.name.replace(/\.(mid|midi)$/i, ''));
      transportRef.current?.stop(); setPlaying(false); setBeat(0);
      update({ ...imported, id: project.id, name: project.name, createdAt: project.createdAt, soundfonts: project.soundfonts });
      setSelectedTrackId(imported.tracks[0]?.id ?? ''); setSelectedPatternId(imported.tracks[0]?.patterns[0]?.id ?? '');
      setSoundFontMessage(`Imported ${imported.tracks.length} MIDI tracks from ${file.name}`);
    } catch (err) { setSoundFontMessage(`MIDI import failed: ${err instanceof Error ? err.message : String(err)}`); }
  };
  const downloadMidi = () => {
    try {
      const data = exportMidi(project); const buffer = new ArrayBuffer(data.byteLength); new Uint8Array(buffer).set(data);
      const blob = new Blob([buffer], { type: 'audio/midi' });
      const url = URL.createObjectURL(blob), link = document.createElement('a');
      link.href = url; link.download = `${project.name.replace(/[\\/:*?"<>|]/g, '_')}.mid`;
      document.body.appendChild(link); link.click(); link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) { setSoundFontMessage(`MIDI export failed: ${err instanceof Error ? err.message : String(err)}`); }
  };

  const deleteSelectedPattern = useCallback(() => {
    if (!selectedTrack || !selectedPattern) return;
    update({
      ...project,
      tracks: project.tracks.map(track => track.id !== selectedTrack.id ? track : {
        ...track,
        patterns: track.patterns.filter(pattern => pattern.id !== selectedPattern.id),
      }),
    });
    setSelectedPatternId('');
    setInspectorTab('track');
  }, [project, selectedPattern, selectedTrack, update]);
  const duplicateSelectedPattern = useCallback(() => {
    if (!selectedTrack || !selectedPattern) return;
    const copy: MusicPattern = {
      ...selectedPattern,
      id: crypto.randomUUID(),
      name: `${selectedPattern.name} copy`,
      start: selectedPattern.start + selectedPattern.length,
      notes: selectedPattern.notes.map(note => ({ ...note, id: crypto.randomUUID() })),
    };
    update({
      ...project,
      tracks: project.tracks.map(track => track.id !== selectedTrack.id ? track : { ...track, patterns: [...track.patterns, copy] }),
    });
    choosePattern(selectedTrack.id, copy.id);
  }, [choosePattern, project, selectedPattern, selectedTrack, update]);

  const ensureAudio = useCallback(async (requireAllMedia=false) => {
    if (!contextRef.current) {
      const Ctor = globalThis.AudioContext ?? (globalThis as any).webkitAudioContext;
      if (!Ctor) { setSoundFontMessage('This browser does not support Web Audio.'); return null; }
      const context: AudioContext = new Ctor();
      contextRef.current = context;
      mixerRef.current = new MusicMixer(context, project);
      engineRef.current = new SoundFontEngine(context, trackId => mixerRef.current?.inputForTrack(trackId) ?? null);
      samplePlayerRef.current=new MusicSamplePlayer(context,trackId=>mixerRef.current?.inputForTrack(trackId)??null);
      transportRef.current = new MusicTransport(engineRef.current, project, () => { setPlaying(false); setBeat(0); },samplePlayerRef.current);
      transportStructureRef.current = structuralSignature(project);
      for (const id of getLoadedSoundFontIds()) {
        const bank = getSoundFontBank(id);
        if (bank) engineRef.current.registerBank(id, bank);
      }
    }
    if (contextRef.current.state === 'suspended') await contextRef.current.resume();
    try { await prepareMusicAudioAssets(project,contextRef.current); }
    catch(error) {
      setSoundFontMessage(`Audio file missing: ${error instanceof Error?error.message:String(error)}. Use Tools → Review audio and SoundFont sources to relink it.`);
      // Reimports and relinks must still work if another project source has gone
      // missing. Only complete timeline playback requires every referenced clip.
      if(requireAllMedia)return null;
    }
    return contextRef.current;
  }, [project]);
  const appendAudioToArrangement = useCallback((asset:MusicAudioAsset,atBeat:number,targetId?:string) => {
    const base=projectRefForAudio.current;
    let target=base.tracks.find(track=>track.id===targetId && track.instrument==='audio')
      ??base.tracks.find(track=>track.instrument==='audio');
    let tracks=[...base.tracks];
    if(!target){
      if(tracks.length>=128)throw new Error('The composition has reached its track limit.');
      target=newMusicTrack(`Audio ${tracks.length+1}`,'audio',tracks.length);
      tracks.push(target);
    }
    const clip=newAudioClip(asset,Math.max(0,atBeat));
    tracks=tracks.map(track=>track.id===target!.id?{...track,audioClips:[...(track.audioClips??[]),clip]}:track);
    update({...base,tracks,audioAssets:[...(base.audioAssets??[]).filter(existing=>existing.id!==asset.id),asset]});
    setSelectedTrackId(target.id);setSelectedAudioClipId(clip.id);setInspectorTab('clip');
    return clip;
  },[update]);
  const importAudio = useCallback(async (file?:File) => {
    if(audioBusy)return;
    setAudioBusy(true);
    try {
      const context=await ensureAudio();if(!context)throw new Error('AudioContext unavailable.');
      const target=audioRelinkTargetRef.current;
      // A relink may change the underlying duration. Do not overwrite the
      // existing audio asset if even one edited clip would become out of range.
      const requiredSeconds=target?Math.max(0,...projectRefForAudio.current.tracks.flatMap(track=>
        (track.audioClips??[]).filter(clip=>clip.assetId===target.id).map(clip=>clip.sourceOutSec))):0;
      let asset:MusicAudioAsset|null;
      if(file){asset=target?await relinkMusicAudioFile(target,file,context,requiredSeconds):await importMusicAudioFile(file,context);}
      else asset=await importDesktopMusicAudio(context,target??undefined,requiredSeconds);
      if(asset){
        if(target){
          const base=projectRefForAudio.current;
          update({...base,audioAssets:(base.audioAssets??[]).map(previous=>previous.id===target.id?asset!:previous)});
          setSoundFontMessage(`${asset.name} relinked. Existing clips are preserved.`);
        }else{
          appendAudioToArrangement(asset,transportRef.current?.positionBeat??beat);
          setBrowserPane('samples');
          setSoundFontMessage(`${asset.name}: audio imported into the arrangement.`);
        }
      }
    }catch(error){setSoundFontMessage(`Audio import failed: ${error instanceof Error?error.message:String(error)}`);}
    finally{audioRelinkTargetRef.current=null;setAudioBusy(false);}
  },[audioBusy,ensureAudio,appendAudioToArrangement,update,beat]);
  const openAudioImport = useCallback(() => {
    audioRelinkTargetRef.current=null;
    if('__TAURI_INTERNALS__' in window){void importAudio();return;}
    audioFileInputRef.current?.click();
  },[importAudio]);
  const reviewMedia = useCallback(async()=>{
    if(checkingMedia)return;
    setCheckingMedia(true);setPanelsMenuOpen(false);
    const generation=++mediaReviewGeneration.current;
    try {
      const report=await inspectMusicProjectMedia(projectRefForAudio.current);
      if(generation!==mediaReviewGeneration.current)return;
      setMediaHealth(report);
      setSoundFontMessage(report.ready ? 'Project media audit complete. All referenced files are available.' :
        `Project media audit found ${report.missing.length} issue(s). Open the media report to relink files.`);
    }catch(error){if(generation===mediaReviewGeneration.current)setSoundFontMessage(`Project media audit failed: ${error instanceof Error?error.message:String(error)}`);}
    finally{if(generation===mediaReviewGeneration.current)setCheckingMedia(false);}
  },[checkingMedia]);
  useEffect(()=>{mediaReviewGeneration.current++;setMediaHealth(null);setCheckingMedia(false);},[rawProject.id]);
  const relinkAudio = useCallback((asset:MusicAudioAsset) => {
    audioRelinkTargetRef.current=asset;
    // Desktop can import through the usual native dialog too. Browser import
    // uses a File and persists it under the ORIGINAL asset ID.
    if('__TAURI_INTERNALS__' in window){void importAudio();return;}
    audioFileInputRef.current?.click();
  },[importAudio]);
  const updateAudioClip = useCallback((clipId:string,patch:MusicAudioClip) => {
    const base=projectRefForAudio.current;
    update({...base,tracks:base.tracks.map(track=>({...track,audioClips:(track.audioClips??[]).map(clip=>clip.id===clipId?patch:clip)}))});
  },[update]);
  const deleteAudioClip = useCallback((clipId:string)=>{
    const base=projectRefForAudio.current;
    update({...base,tracks:base.tracks.map(track=>({...track,audioClips:(track.audioClips??[]).filter(clip=>clip.id!==clipId)}))});
    setSelectedAudioClipId('');
  },[update]);
  const splitSelectedAudio = useCallback(()=>{
    if(!selectedAudioClip||!selectedTrack)return;
    try{
      const [first,second]=splitAudioClip(selectedAudioClip,project.bpm,beat);
      update({...project,tracks:project.tracks.map(track=>track.id!==selectedTrack.id?track:{...track,
        audioClips:(track.audioClips??[]).flatMap(clip=>clip.id===first.id?[first,second]:[clip])})});
      setSelectedAudioClipId(second.id);
    }catch(error){setSoundFontMessage(error instanceof Error?error.message:String(error));}
  },[selectedAudioClip,selectedTrack,project,beat,update]);
  const beginAudioMove = (event:ReactPointerEvent<HTMLElement>,trackId:string,clip:MusicAudioClip)=>{
    if(event.button!==0)return;
    const startX=event.clientX,origin=clip.startBeat;
    activeMixerGesture.current=`audio:${clip.id}`;
    const move=(ev:PointerEvent)=>{
      const next=moveAudioClip(clip,origin+(ev.clientX-startX)/pxBeat);
      const base=projectForDrag.current;
      update({...base,tracks:base.tracks.map(track=>track.id!==trackId?track:{...track,
        audioClips:(track.audioClips??[]).map(item=>item.id===clip.id?next:item)})});
    };
    const end=()=>{window.removeEventListener('pointermove',move);window.removeEventListener('pointerup',end);window.removeEventListener('pointercancel',end);finishMixerGesture();};
    window.addEventListener('pointermove',move);window.addEventListener('pointerup',end);window.addEventListener('pointercancel',end);
  };
  const toggleMicrophoneRecording = useCallback(async()=>{
    const running=audioRecorderRef.current;
    if(running){
      audioRecorderRef.current=null;setRecording(false);
      if(recordingTimerRef.current){clearInterval(recordingTimerRef.current);recordingTimerRef.current=null;}
      setAudioBusy(true);
      let bytes:Uint8Array|null=null;
      const name=`Huelith Recording ${new Date().toISOString().replace(/[.:]/g,'-')}.wav`;
      try{
        bytes=await running.stop();
        const context=await ensureAudio();if(!context)throw new Error('AudioContext unavailable.');
        const asset=await importMusicAudioFile(new File([new Uint8Array(bytes)],name,{type:'audio/wav'}),context,{recorded:true});
        appendAudioToArrangement(asset,recordingStartBeatRef.current,recordingTrackRef.current);
        setSoundFontMessage(`Recorded ${asset.durationSeconds.toFixed(1)} seconds of PCM audio. Saved to local audio storage.`);
      }catch(error){
        const problem=error instanceof Error?error.message:String(error);
        if(bytes?.length){
          try{
            const fallback=await saveBytes(bytes,name,'audio/wav',[{name:'WAV Audio',extensions:['wav']}]);
            setSoundFontMessage(`The recording could not be added to Music Studio (${problem}). ${fallback?'The original WAV was saved separately: '+fallback:'Use a free-storage device and record again.'}`);
          }catch(saveError){setSoundFontMessage(`Recording was not saved: ${problem}. Backup WAV failed: ${saveError instanceof Error?saveError.message:String(saveError)}`);}
        }else setSoundFontMessage(`Recording could not be saved: ${problem}`);
      }
      finally{setAudioBusy(false);}
      return;
    }
    setAudioBusy(true);
    try{
      const context=await ensureAudio();if(!context)throw new Error('AudioContext unavailable.');
      const recorder=await startMicrophoneRecording(context);
      audioRecorderRef.current=recorder;
      recordingStartBeatRef.current=transportRef.current?.positionBeat??beat;
      recordingTrackRef.current=projectRefForAudio.current.tracks.find(track=>track.instrument==='audio'&&track.armed)?.id ?? (selectedTrack?.instrument==='audio'?selectedTrack.id:'');
      setRecordingSeconds(0);setRecording(true);
      recordingTimerRef.current=setInterval(()=>{const elapsed=(performance.now()-recorder.startedAt)/1000;setRecordingSeconds(elapsed);
        if(elapsed>=MAX_RECORD_SECONDS&&audioRecorderRef.current===recorder)void toggleMicrophoneRecording();},200);
      setSoundFontMessage('Recording unmonitored PCM from the system input. Press Stop Recording to save it.');
    }catch(error){setSoundFontMessage(`Microphone recording failed: ${error instanceof Error?error.message:String(error)}`);}
    finally{setAudioBusy(false);}
  },[ensureAudio,appendAudioToArrangement,selectedTrack,beat]);
  const freezeSelectedTrack=useCallback(async()=>{
    if(!selectedTrack||selectedTrack.instrument==='audio'||audioBusy)return;
    if(project.tracks.length>=128){setSoundFontMessage('Freezing requires a free audio track slot.');return;}
    setAudioBusy(true);
    try{
      // Render a dry SoundFont stem through the existing offline engine, then
      // retain the ORIGINAL MIDI track muted for non-destructive unfreezing.
      const dry={...selectedTrack,mute:false,solo:false,volume:1,pan:0,sendA:-36,sendB:-36,
        effects:[],output:'master' as const,automation:{volume:[],pan:[],sendA:[],sendB:[]}};
      const stem:MusicProject={...project,loop:{...project.loop,enabled:false},tracks:[dry],
        mastering:{...(project.mastering??DEFAULT_MASTERING),inputDb:0,outputDb:0,limiterEnabled:false,normalizeWav:false},
        aux:{...(project.aux??DEFAULT_AUX),reverbWet:0,delayWet:0}};
      const wav=await renderMusicWav(stem,{bits:16,sampleRate:48000});
      const context=await ensureAudio();if(!context)throw new Error('AudioContext unavailable.');
      const asset=await importMusicAudioFile(new File([new Uint8Array(wav)],`${selectedTrack.name} stem.wav`,{type:'audio/wav'}),context);
      const audioTrack=newMusicTrack(`${selectedTrack.name} • Frozen`,'audio',project.tracks.length);
      audioTrack.frozenFromTrackId=selectedTrack.id;
      audioTrack.frozenOriginalMute=selectedTrack.mute;
      audioTrack.frozenOriginalSolo=selectedTrack.solo;
      audioTrack.solo=selectedTrack.solo;
      audioTrack.volume=selectedTrack.volume;audioTrack.pan=selectedTrack.pan;
      audioTrack.effects=selectedTrack.effects.map(effect=>({...effect,params:effect.params?{...effect.params}:undefined}));
      audioTrack.sendA=selectedTrack.sendA;audioTrack.sendB=selectedTrack.sendB;audioTrack.output=selectedTrack.output;
      // The stem is dry. Restore the source track's mixer automation on the
      // frozen audio track so volume, pan and send movements remain audible.
      audioTrack.automation=selectedTrack.automation ? {
        volume:(selectedTrack.automation.volume??[]).map(point=>({...point})),
        pan:(selectedTrack.automation.pan??[]).map(point=>({...point})),
        sendA:(selectedTrack.automation.sendA??[]).map(point=>({...point})),
        sendB:(selectedTrack.automation.sendB??[]).map(point=>({...point})),
      } : audioTrack.automation;
      audioTrack.audioClips=[newAudioClip(asset,0)];
      update({...project,tracks:[...project.tracks.map(track=>track.id===selectedTrack.id?{...track,mute:true,solo:false}:track),audioTrack],
        audioAssets:[...(project.audioAssets??[]),asset]});
      setSelectedTrackId(audioTrack.id);setSelectedAudioClipId(audioTrack.audioClips[0].id);
      setSoundFontMessage(`${selectedTrack.name} frozen to editable audio. The MIDI track remains in the project (muted).`);
    }catch(error){setSoundFontMessage(`Freeze failed: ${error instanceof Error?error.message:String(error)}`);}
    finally{setAudioBusy(false);}
  },[selectedTrack,project,ensureAudio,update,audioBusy]);
  const unfreezeSelectedTrack=useCallback(()=>{
    if(!selectedTrack?.frozenFromTrackId)return;
    const originalId=selectedTrack.frozenFromTrackId;
    const base=projectRefForAudio.current;
    const frozenAssets=new Set((selectedTrack.audioClips??[]).map(clip=>clip.assetId));
    const remaining=base.tracks.filter(track=>track.id!==selectedTrack.id).map(track=>track.id===originalId?{...track,
      mute:selectedTrack.frozenOriginalMute??false,solo:selectedTrack.frozenOriginalSolo??false}:track);
    const references=new Set(remaining.flatMap(track=>(track.audioClips??[]).map(clip=>clip.assetId)));
    update({...base,tracks:remaining,audioAssets:(base.audioAssets??[]).filter(asset=>!frozenAssets.has(asset.id)||references.has(asset.id))});
    setSelectedTrackId(originalId);setSelectedAudioClipId('');
  },[selectedTrack,update]);
  const saveAudioSource =useCallback(async(asset:MusicAudioAsset)=>{
    try{
      const context=await ensureAudio();if(!context)throw Error('AudioContext unavailable.');
      const buffer=await loadMusicAudioAsset(asset,context);
      const wav=encodeMusicWav(buffer,16);
      const saved=await saveBytes(wav,`${asset.name.replace(/\.[^.]+$/,'')}.wav`,'audio/wav',[{name:'WAV Audio',extensions:['wav']}]);
      setSoundFontMessage(saved?`Saved source WAV: ${saved}`:'WAV download cancelled.');
    }catch(error){setSoundFontMessage(error instanceof Error?error.message:String(error));}
  },[ensureAudio]);
  const previewSingleNote = useCallback(async (track: MusicTrack, pitch: number, velocity = 0.85, lengthBeats = 0.5) => {
    const context = await ensureAudio();
    if (!context || !engineRef.current) return;
    const count = engineRef.current.playNote(track, pitch, velocity, context.currentTime + 0.02, Math.max(0.1, lengthBeats * 60 / project.bpm));
    if (!count) setSoundFontMessage(engineRef.current.lastPlaybackError ?? `The selected preset has no sample at ${pitchName(pitch)}.`);
    else setSoundFontMessage('');
  }, [ensureAudio, project.bpm]);
  const handlePlayPause = useCallback(async () => {
    if (playing) { transportRef.current?.pause(); setPlaying(false); return; }
    const context = await ensureAudio(true);
    if (!context) return;
    transportRef.current?.play(beat);
    setPlaying(true);
    if (!loadedSoundFonts.length && !project.tracks.some(track=>(track.audioClips?.length??0)>0)) setSoundFontMessage('No audio or SoundFont banks loaded. Import an SF2 or audio recording.');
  }, [beat, ensureAudio, loadedSoundFonts.length, playing]);
  const handleStop = useCallback(() => {
    transportRef.current?.stop();
    setPlaying(false);
    setBeat(0);
  }, []);
  const addImportedBank = useCallback((imported: Awaited<ReturnType<typeof importSoundFontFile>>, existing?: MusicSoundFontLibrary) => {
    engineRef.current?.registerBank(imported.library.id, imported.bank);
    attemptedBankRestores.current.delete(imported.library.id);
    setLoadedSoundFonts(getLoadedSoundFontIds());
    const selected = selectedTrack;
    const first = imported.library.presets.find(entry => entry.bank === 0 && entry.preset === 0) ?? imported.library.presets[0];
    const updatedTracks = project.tracks.map(track => {
      if (existing ? track.soundfont !== existing.id : track.id !== selected?.id) return track;
      const keepPreset = existing && imported.library.presets.some(entry => entry.bank === track.bank && entry.preset === track.preset);
      const preset = keepPreset ? imported.library.presets.find(entry => entry.bank === track.bank && entry.preset === track.preset)! : first;
      return { ...track, soundfont: imported.library.id, bank: preset.bank, preset: preset.preset, presetName: preset.name };
    });
    const libraries = existing
      ? (project.soundfonts ?? []).map(library => library.id === existing.id ? imported.library : library)
      : [...(project.soundfonts ?? []), imported.library];
    update({ ...project, tracks: updatedTracks, soundfonts: libraries });
    setSoundFontMessage(`${imported.library.name}: ${imported.library.presetCount} real presets loaded.`);
    setCacheWarning(!imported.cached && imported.library.source.startsWith('cache://')
      ? 'The SoundFont plays now, but browser storage was unavailable. Reimport it after restarting Huelith.' : '');
  }, [project, selectedTrack, update]);
  const importSf2FromDesktop = useCallback(async (existing?: MusicSoundFontLibrary) => {
    setImportingSoundFont(true);
    try {
      const imported = await importDesktopSoundFont(existing);
      if (imported) addImportedBank(imported, existing);
    } catch (err) { setSoundFontMessage(`SF2 import failed: ${err instanceof Error ? err.message : String(err)}`); }
    finally { setImportingSoundFont(false); }
  }, [addImportedBank]);
  const onImportButton = useCallback(() => {
    relinkTargetRef.current = null;
    if ('__TAURI_INTERNALS__' in window) { void importSf2FromDesktop(); return; }
    fileInputRef.current?.click();
  }, [importSf2FromDesktop]);
  const onRelinkBank = useCallback((library: MusicSoundFontLibrary) => {
    relinkTargetRef.current = library;
    if ('__TAURI_INTERNALS__' in window) { void importSf2FromDesktop(library); return; }
    fileInputRef.current?.click();
  }, [importSf2FromDesktop]);
  const onWebImport = useCallback(async (file: File | undefined) => {
    const existing = relinkTargetRef.current ?? undefined;
    relinkTargetRef.current = null;
    if (!file) return;
    setImportingSoundFont(true);
    try { addImportedBank(await importSoundFontFile(file, existing), existing); }
    catch (err) { setSoundFontMessage(`SF2 import failed: ${err instanceof Error ? err.message : String(err)}`); }
    finally { setImportingSoundFont(false); }
  }, [addImportedBank]);
  useEffect(() => {
    if (!playing) { setMeterLevels({});setMeterPeaks({}); return; }
    let animation = 0;
    const frame = () => {
      const t = transportRef.current;
      if (t && !transportSliderDragRef.current && !seekGesture.current) {
        const position = t.positionBeat;
        mixerRef.current?.sync(projectRefForAudio.current, position);
        setBeat(position);
        setWavePhase(position);
        // The piano playhead animates at display FPS; meters sample at ~20 Hz.
        // A large composition should not re-read hundreds of FFT buffers 60×/s.
        if(performance.now()-lastMeterFrame.current>=50){
          lastMeterFrame.current=performance.now();
          const ids=[...projectRefForAudio.current.tracks.map(track=>track.id),'aux-a','aux-b','master'];
          const readings=ids.map(id=>[id,mixerRef.current?.meterReading(id)??{rms:0,peak:0,rmsDb:-96,peakDb:-96}] as const);
          setMeterLevels(Object.fromEntries(readings.map(([id,value])=>[id,value.rms])));
          setMeterPeaks(Object.fromEntries(readings.map(([id,value])=>[id,value.peak])));
        }
      }
      animation = requestAnimationFrame(frame);
    };
    animation = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(animation);
  }, [playing]);
  useEffect(() => {
    if (!showSoundFontChooser && !showWavDialog) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !exportingWav) { setShowSoundFontChooser(false); setShowWavDialog(false); }
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [showSoundFontChooser, showWavDialog, exportingWav]);
  useEffect(() => () => {
    transportRef.current?.dispose();
    transportRef.current = null;
    audioRecorderRef.current?.cancel();audioRecorderRef.current=null;
    if(recordingTimerRef.current)clearInterval(recordingTimerRef.current);
    samplePlayerRef.current?.dispose();samplePlayerRef.current=null;
    engineRef.current?.dispose();
    engineRef.current = null;
    mixerRef.current?.dispose();
    mixerRef.current = null;
    const context = contextRef.current;
    contextRef.current = null;
    if (context) void context.close().catch(() => {});
  }, []);

  const exportWav = useCallback(async () => {
    if (exportingWav) return;
    setExportingWav(true);
    setSoundFontMessage('Rendering WAV from SoundFont samples and mixer effects…');
    try {
      let analysis = '';
      const wav = await renderMusicWav(project, { bits: wavBits, sampleRate: wavRate, onAnalysis: report => {
        analysis = ` · Peak ${report.outputPeakDb.toFixed(1)} dBFS · ${report.appliedGainDb>=0?'+':''}${report.appliedGainDb.toFixed(1)} dB normalization`;
      } });
      const result = await saveBytes(wav, `${project.name.replace(/[\\/:*?"<>|]/g, '_') || 'Huelith Music'}.wav`, 'audio/wav', [{ name: 'WAV Audio', extensions: ['wav'] }]);
      setSoundFontMessage(result ? `WAV exported: ${result}${analysis}` : 'WAV export cancelled.');
      setShowWavDialog(false);
    } catch (error) { setSoundFontMessage(`WAV export failed: ${error instanceof Error ? error.message : String(error)}`); }
    finally { setExportingWav(false); }
  }, [project, wavBits, wavRate, exportingWav]);
  const sendToVideo = useCallback(async () => {
    if (!onSendToVideo || sendingToVideo || exportingWav) return;
    setSendingToVideo(true);
    setSoundFontMessage('Rendering soundtrack for Video Editor…');
    try { await onSendToVideo(project); }
    catch (error) { setSoundFontMessage(`Video handoff failed: ${error instanceof Error ? error.message : String(error)}`); }
    finally { setSendingToVideo(false); }
  }, [onSendToVideo, project, sendingToVideo, exportingWav]);
  const assignSoundFont = (library: MusicSoundFontLibrary) => {
    if (!selectedTrack) return;
    if(selectedTrack.instrument==='audio'){setSoundFontMessage('Choose an instrument track to use a SoundFont.');return;}
    if (!loadedSoundFonts.includes(library.id)) { setSoundFontMessage(`${library.name} is missing. Relink the actual SF2 file.`); return; }
    const preset = library.presets.find(item => item.bank === selectedTrack.bank && item.preset === selectedTrack.preset) ?? library.presets[0];
    updateTrack(selectedTrack.id, { soundfont: library.id, bank: preset.bank, preset: preset.preset, presetName: preset.name });
    setShowSoundFontChooser(false);
  };
  const chooseInstrumentPreset = (library: MusicSoundFontLibrary, preset: MusicPresetRef) => {
    if (!selectedTrack) return;
    if(selectedTrack.instrument==='audio'){setSoundFontMessage('Choose an instrument track to use a SoundFont.');return;}
    if (!loadedSoundFonts.includes(library.id)) { onRelinkBank(library); return; }
    updateTrack(selectedTrack.id, {soundfont: library.id, bank: preset.bank, preset: preset.preset,
      presetName: preset.name, instrument: preset.bank === 128 ? 'drums' : 'soundfont'});
    setSoundFontMessage(`${preset.name} selected for ${selectedTrack.name}.`);
  };
  const auditionInstrumentPreset = (library: MusicSoundFontLibrary, preset: MusicPresetRef) => {
    if (!selectedTrack || !loadedSoundFonts.includes(library.id)) return;
    const pitch = preset.bank === 128 ? 36 : 60;
    void previewSingleNote({...selectedTrack, soundfont: library.id, bank: preset.bank,
      preset: preset.preset, presetName: preset.name, instrument: preset.bank === 128 ? 'drums' : 'soundfont'}, pitch, 0.82, 0.35);
  };
  const switchMode = (nextMode: Mode) => {
    setMode(nextMode);
    const panel: MusicPanelId = nextMode === 'Arrange' ? 'arrange' : nextMode === 'Piano Roll' ? 'piano' : nextMode === 'Mixer' ? 'mixer' : 'design';
    setHiddenPanels(previous => previous.filter(item => item !== panel));
  };
  const toolsMenuRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!panelsMenuOpen) return;
    const onOutside = (event: PointerEvent) => {
      if (!toolsMenuRef.current?.contains(event.target as Node)) setPanelsMenuOpen(false);
    };
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {event.preventDefault();setPanelsMenuOpen(false);}
    };
    window.addEventListener('pointerdown', onOutside);
    window.addEventListener('keydown', onEscape);
    return () => {window.removeEventListener('pointerdown', onOutside);window.removeEventListener('keydown', onEscape);};
  }, [panelsMenuOpen]);
  const toggleSidebar = (side: 'browser' | 'inspector') => {
    if (window.innerWidth <= 1120 && dock.floating[side]) {dock.dockPanel(side);setHiddenPanels(previous => [...new Set([...previous,side])]);return;}
    if (window.innerWidth <= 1120 && !dock.floating[side]) {
      setHiddenPanels(previous => previous.filter(item => item !== side));
      dock.floatPanel(side);
      return;
    }
    setHiddenPanels(previous => previous.includes(side) ? previous.filter(item => item !== side) : [...previous, side]);
  };
  const browserQuery = filter.trim().toLowerCase();
  const filteredLibraries = (project.soundfonts ?? []).filter(font => `${font.name} ${font.subtitle}`.toLowerCase().includes(browserQuery));
  const filteredTracks = project.tracks.filter(track => `${track.name} ${track.presetName ?? ''}`.toLowerCase().includes(browserQuery));
  const filteredPresets = allPresets.filter(preset => preset.name.toLowerCase().includes(browserQuery));
  const currentTrackView = selectedTrack ? enrichMusicTrack(selectedTrack, project.tracks.findIndex(track => track.id === selectedTrack.id)) : null;

  return (
    <div className="hm14-studio hm15-workspace hm21-workspace" ref={workspaceRef} tabIndex={-1} aria-label="Huelith Music Studio">
      <header className="hm14-topbar hm21-transport-header">
        <div className="hm14-logo-group">
          <div className="hm14-logo-badge">H</div>
          <div className="hm14-title-stack">
            <strong>Huelith Music Studio</strong>
            <span>{project.name} • Project</span>
          </div>
          <span className="hm14-status-pill"><SaveRounded fontSize="inherit" /> Music workspace</span>
        </div>
        <div className="hm14-transport">
          <button title="Stop" onClick={handleStop}><Stop fontSize="small" /></button>
          <button title={playing ? 'Pause transport' : 'Play transport'} className="hm14-play-primary" onClick={() => void handlePlayPause()}>{playing ? <Pause /> : <PlayArrow />}</button>
          <button title={recording?'Stop and save microphone recording':'Record microphone / system input'} aria-label={recording?'Stop Recording':'Record microphone'}
            onClick={() => void toggleMicrophoneRecording()} disabled={audioBusy}
            className={recording ? 'hm14-record hm14-record-armed hm23-record-active' : 'hm14-record'}><FiberManualRecord fontSize="small" /></button>
          {recording && <span className="hm23-record-time" role="status">REC {clock(recordingSeconds)}</span>}
          <time>{clock(beat * 60 / project.bpm)}</time>
          <span className="hm14-end-time">/ {clock(projectLengthBeats(project) * 60 / project.bpm)}</span>
        </div>
        <div className="hm14-toolbar-settings hm21-toolbar-settings">
          <label>Tempo <input aria-label="Tempo BPM" type="number" min={20} max={300} value={project.bpm} onChange={event => { const value = Number(event.target.value); if (value >= 20 && value <= 300) update({ ...project, bpm: value }); }} /></label>
          <label>Meter <select aria-label="Time signature numerator" value={project.timeSignature.numerator} onChange={event => update({ ...project, timeSignature: { ...project.timeSignature, numerator: Number(event.target.value) } })}>{[2, 3, 4, 5, 6, 7, 8, 9, 12].map(value => <option key={value} value={value}>{value}</option>)}</select><span>/</span><select aria-label="Time signature denominator" value={project.timeSignature.denominator} onChange={event => update({ ...project, timeSignature: { ...project.timeSignature, denominator: Number(event.target.value) as 2 | 4 | 8 | 16 } })}>{[2, 4, 8, 16].map(value => <option key={value} value={value}>{value}</option>)}</select></label>
          <label>Snap <select value={snap} onChange={event => setSnap(Number(event.target.value) as (typeof SNAP_OPTIONS)[number])}>{SNAP_OPTIONS.map(value => <option key={value} value={value}>{value >= 1 ? `${value}` : `1/${1 / value}`}</option>)}</select></label>
          <button className={project.loop.enabled ? 'hm14-soft-button hm14-soft-button-active' : 'hm14-soft-button'} onClick={() => update({ ...project, loop: { ...project.loop, enabled: !project.loop.enabled } })}><LoopIcon fontSize="small" /> Loop</button>
          <label className="hm15-transport-scrub hm16-transport-scrub">Position <input aria-label="Timeline playhead slider" type="range" min={0} max={maxBeat} step={0.01} value={Math.min(beat, maxBeat)} onPointerDown={startSliderScrub} onPointerUp={finishSliderScrub} onPointerCancel={finishSliderScrub} onChange={event => seekTo(Number(event.target.value))} onKeyUp={event => transportRef.current?.seek(Number(event.currentTarget.value))}/></label>
          <div className="hm20-history-actions"><button className="hm14-soft-button" title="Undo last music edit (Ctrl+Z)" aria-label="Undo music edit" disabled={!editingHistory.current.past.length} onClick={undoMusic}>Undo</button><button className="hm14-soft-button" title="Redo music edit (Ctrl+Shift+Z)" aria-label="Redo music edit" disabled={!editingHistory.current.future.length} onClick={redoMusic}>Redo</button></div>
          <div ref={toolsMenuRef} className="hm15-panel-menu-wrap hm21-tools-menu-wrap">
            <button className="hm14-soft-button" aria-label="More music tools" aria-expanded={panelsMenuOpen} onClick={() => setPanelsMenuOpen(previous => !previous)}><ViewQuilt fontSize="small"/> Tools</button>
            {panelsMenuOpen && <div className="hm15-panel-menu hm21-tools-menu">
              <div className="hm21-tools-heading">Workspace</div>
              <button onClick={() => {sizes.reset();setPanelsMenuOpen(false);}}>Reset panel layout</button>
              {(['browser', 'inspector', 'arrange', 'piano', 'mixer', 'design'] as const).map(id => <div key={id} className="hm15-menu-line">
                <button onClick={() => { setHiddenPanels(previous => previous.includes(id) ? previous.filter(item => item !== id) : [...previous, id]); setPanelsMenuOpen(false); }}>{hiddenPanels.includes(id) ? 'Show' : 'Hide'} {id}</button>
                <button onClick={() => {setHiddenPanels(previous=>previous.filter(item=>item!==id));dock.floating[id] ? dock.dockPanel(id) : dock.floatPanel(id);setPanelsMenuOpen(false);}}>{dock.floating[id] ? 'Dock' : 'Float'}</button>
              </div>)}
              <div className="hm21-tools-heading">Project & media</div>
              {onSaveAs && <button disabled={recording} onClick={()=>{
                setPanelsMenuOpen(false);
                void onSaveAs().catch(error=>setSoundFontMessage(`Save As failed: ${error instanceof Error?error.message:String(error)}`));
              }}>Save composition as… (Ctrl+Shift+S)</button>}
              <button onClick={()=>void reviewMedia()} disabled={checkingMedia}>Review audio and SoundFont sources</button>
              <div className="hm21-tools-heading">MIDI files</div>
              <button onClick={() => {setPanelsMenuOpen(false);midiImportInputRef.current?.click();}}><FileOpen fontSize="small"/> Import MIDI</button>
              <button onClick={() => {setPanelsMenuOpen(false);downloadMidi();}}><SaveAlt fontSize="small"/> Export MIDI</button>
            </div>}
          </div>
          <input ref={midiImportInputRef} type="file" hidden accept=".mid,.midi,audio/midi" onChange={event => { void importMidiFile(event.currentTarget.files?.[0]); event.currentTarget.value = ''; }}/>
          <input ref={audioFileInputRef} type="file" hidden accept=".wav,.mp3,.ogg,.flac,.webm,.m4a,audio/*" onChange={event=>{
            const file=event.currentTarget.files?.[0];if(file)void importAudio(file);
            event.currentTarget.value='';
          }}/>
          <input ref={fileInputRef} type="file" accept=".sf2" hidden aria-label="Import SoundFont file" onChange={event => {
            const file = event.currentTarget.files?.[0];
            void onWebImport(file);
            event.currentTarget.value = '';
          }}/>
          {onSendToVideo && <button className="hm14-export-button" onClick={() => void sendToVideo()} disabled={sendingToVideo || exportingWav} title="Render the composition and place it as an editable linked soundtrack in Video Editor">{sendingToVideo ? "Rendering soundtrack…" : "Send to Video Editor"}</button>}
          <button className="hm14-soft-button hm23-import-button" onClick={openAudioImport} disabled={audioBusy} title="Import a recorded or sampled audio file"><Waves fontSize="small"/> {audioBusy?'Processing audio…':'Import Audio'}</button>
          <button className="hm14-export-button" onClick={() => setShowWavDialog(true)}><Upload fontSize="small" /> Export WAV</button>
        </div>
      </header>

      {mediaHealth && <section className="hm24-media-health" role="region" aria-label="Music project media report">
        <div className="hm24-media-head">
          <div><strong>Project Media Check</strong><span>{mediaHealth.audioCount} referenced audio files · {mediaHealth.bankCount} SoundFonts</span></div>
          <div><span className={mediaHealth.ready?'hm24-media-good':'hm24-media-bad'}>
            {mediaHealth.ready?'Sources available':`${mediaHealth.missing.length} missing source(s)`}</span>
            <button type="button" onClick={()=>void reviewMedia()} disabled={checkingMedia} aria-label="Refresh music media report">{checkingMedia?'Checking…':'Refresh'}</button>
            <button type="button" onClick={()=>setMediaHealth(null)} aria-label="Close music media report">Close</button></div>
        </div>
        {mediaHealth.missing.length>0 && <div className="hm24-media-issues">{mediaHealth.missing.map(issue=><div className="hm24-media-issue" key={`${issue.type}:${issue.id}`}>
          <div><strong>{issue.name}</strong><small>{issue.message} · {issue.references} reference(s)</small></div>
          {issue.type==='audio' && (project.audioAssets??[]).find(asset=>asset.id===issue.id) &&
            <button type="button" onClick={()=>relinkAudio(project.audioAssets!.find(asset=>asset.id===issue.id)!)}>Relink audio</button>}
          {issue.type==='soundfont' && (project.soundfonts??[]).find(bank=>bank.id===issue.id) &&
            <button type="button" onClick={()=>onRelinkBank(project.soundfonts!.find(bank=>bank.id===issue.id)!)}>Relink SF2</button>}
        </div>)}</div>}
        {mediaHealth.unreferencedAudio.length>0 && <p className="hm24-media-note">
          {mediaHealth.unreferencedAudio.length} unused audio reference(s) are present in this composition. They are retained deliberately; files may be shared with other projects.
        </p>}
        <p className="hm24-media-note">Projects store editable arrangements and file references, not original audio or SF2 data. Keep separate copies of recordings and SoundFonts for portability.</p>
      </section>}

      <div className={`hm14-layout hm20-layout ${!dock.floating.browser && isPanelShown('browser') ? 'hm20-dock-left' : ''} ${!dock.floating.inspector && isPanelShown('inspector') ? 'hm20-dock-right' : ''}`} style={sizes.cssStyle}>
        <aside className={panelClasses('browser', `hm14-sidebar hm14-browser ${isPanelShown('browser') ? '' : 'hm15-panel-hidden'}`)} style={floatStyle('browser')} onPointerDown={() => dock.bringForward('browser')}>
          <div className="hm15-side-dockbar"><strong>Library</strong>{panelCommands('browser')}</div>
          <div className="hm14-browser-nav">
            {MUSIC_BROWSER_PANES.map(pane => {
              const Icon = ICON_BY_PANE[pane.id as MusicBrowserPane];
              return <button key={pane.id} className={browserPane === pane.id ? 'hm14-browser-tab hm14-browser-tab-active' : 'hm14-browser-tab'} onClick={() => setBrowserPane(pane.id as MusicBrowserPane)}><Icon fontSize="small" /><span>{pane.label}</span></button>;
            })}
          </div>
          <label className="hm14-search"><Search fontSize="small" /><input value={filter} onChange={event => setFilter(event.target.value)} placeholder="Search instruments and audio..." aria-label="Search browser" /></label>
          <div className="hm14-chip-row">
            <span className={browserPane === 'soundfonts' ? 'hm14-chip hm14-chip-active' : 'hm14-chip'}>SoundFonts</span>
            <span className="hm14-chip">Instruments</span>
            <span className="hm14-chip">Drums</span>
            <span className="hm14-chip">Loops</span>
            <span className="hm14-chip">Audio</span>
          </div>
          {browserPane === 'soundfonts' && (
            <>
              <section className="hm14-sf-card">
                <div className="hm14-sf-icon">SF</div>
                <div>
                  <h3>SoundFonts</h3>
                  <p>Import a genuine .sf2 bank to load its presets and play sampled instruments. No demo banks are bundled.</p>
                </div>
                <div className="hm14-sf-actions">
                  <button onClick={onImportButton} disabled={importingSoundFont}><Add fontSize="small" /> {importingSoundFont ? "Importing…" : "Import .SF2"}</button>
                  <button onClick={() => setShowSoundFontChooser(true)}><SettingsInputComponent fontSize="small" /> Browse</button>
                  <button onClick={() => switchMode('Sound Design')}><AutoAwesome fontSize="small" /> Sound Design</button>
                </div>

                {!!soundFontMessage && <p className="hm14-sf-message" role="status">{soundFontMessage}</p>}
                {!!cacheWarning && <p className="hm14-sf-warning" role="alert">{cacheWarning}</p>}
                <p className="hm14-sf-loaded">{loadedSoundFonts.length} bank{loadedSoundFonts.length === 1 ? '' : 's'} loaded for real sample playback</p>
              </section>
              <section className="hm14-list-card">
                <div className="hm14-section-minihead">Imported SoundFonts ({filteredLibraries.length}) <button className="hm16-chooser-open" onClick={() => setShowSoundFontChooser(true)}>View all</button></div>
                <div className="hm16-sf-tile-grid">
                  {filteredLibraries.map(font => <button key={font.id} title={font.name} className={font.id === selectedLibraryId ? 'hm16-sf-tile hm16-sf-tile-active' : 'hm16-sf-tile'} onClick={() => loadedSoundFonts.includes(font.id) ? assignSoundFont(font) : onRelinkBank(font)}><Album fontSize="small"/><span>{font.name}</span><small>{loadedSoundFonts.includes(font.id) ? 'Ready' : 'Relink'}</small></button>)}
                  <button className="hm16-sf-tile hm16-sf-add" onClick={() => setShowSoundFontChooser(true)} title="Choose or import a SoundFont"><Add/><span>Choose bank</span></button>
                </div>
                {selectedLibrary?.imported && !loadedSoundFonts.includes(selectedLibrary.id) && (
                  <button className="hm14-soft-button hm14-relink" onClick={() => onRelinkBank(selectedLibrary)}>Relink missing .sf2 bank</button>
                )}
              </section>
              <section className="hm14-list-card hm21-preset-spotlight">
                <div className="hm14-section-minihead">Current instrument</div>
                <div className="hm21-selected-instrument"><Piano fontSize="small"/><span><strong>{selectedTrack?.presetName ?? 'No preset selected'}</strong><small>{selectedLibrary?.name ?? 'Import a SoundFont'}</small></span></div>
                <button className="hm16-open-font-chooser" onClick={() => setShowSoundFontChooser(true)}>Browse {selectedLibrary?.presetCount ?? 0} instruments</button>
              </section>
            </>
          )}
          {browserPane === 'instruments' && (
            <section className="hm14-list-card hm14-flex-fill">
              <div className="hm14-section-minihead">Tracks</div>
              <div className="hm14-vertical-list">
                {filteredTracks.map(track => <button key={track.id} className={track.id === selectedTrack?.id ? 'hm14-list-item hm14-list-item-active' : 'hm14-list-item'} onClick={() => { setSelectedTrackId(track.id); setInspectorTab('track'); }}><span className="hm14-color-dot" style={{ background: track.color }} /><span><strong>{track.name}</strong><small>{track.presetName ?? findPresetName(project.soundfonts, track.soundfont, track.bank, track.preset)}</small></span></button>)}
              </div>
              <div className="hm14-stack-actions">
                <button onClick={() => { const track = newMusicTrack(`Instrument ${project.tracks.length + 1}`, 'soundfont', project.tracks.length); update({ ...project, tracks: [...project.tracks, track] }); setSelectedTrackId(track.id); }}><Add fontSize="small" /> Add instrument track</button>
                <button onClick={() => { const track = newMusicTrack(`Drums ${project.tracks.length + 1}`, 'drums', project.tracks.length); update({ ...project, tracks: [...project.tracks, track] }); setSelectedTrackId(track.id); }}><Add fontSize="small" /> Add drum track</button>
                <button onClick={() => {const track=newMusicTrack(`Audio ${project.tracks.length+1}`,'audio',project.tracks.length);update({...project,tracks:[...project.tracks,track]});setSelectedTrackId(track.id);setBrowserPane('samples');}} disabled={project.tracks.length>=128}><Waves fontSize="small"/> Add audio track</button>
              </div>
            </section>
          )}
          {browserPane === 'library' && (
            <section className="hm21-library-start">
              <h3>Start creating</h3><p>Quick access to your music tools and imported instrument collection.</p>
              <button onClick={() => setShowSoundFontChooser(true)}><Album fontSize="small"/> Browse imported SoundFonts</button>
              <button onClick={() => switchMode('Arrange')}><QueueMusic fontSize="small"/> Open Composition</button>
              <button onClick={() => switchMode('Piano Roll')}><Piano fontSize="small"/> Open Piano Roll</button>
              <button onClick={() => switchMode('Mixer')}><Tune fontSize="small"/> Open Mixer</button>
            </section>
          )}
          {browserPane==='samples' && <section className="hm23-audio-library" aria-label="Audio asset library">
            <h3>Samples & Recordings</h3><p>Imported audio and microphone recordings are real timeline assets. Audio files stay separate from the .huelith project.</p>
            <div className="hm23-audio-library-actions">
              <button onClick={openAudioImport} disabled={audioBusy}><FileOpen fontSize="small"/> Import audio</button>
              <button onClick={()=>void toggleMicrophoneRecording()} disabled={audioBusy}><FiberManualRecord fontSize="small"/> {recording?'Stop recording':'Record mic'}</button>
            </div>
            {(project.audioAssets??[]).filter(asset=>asset.name.toLowerCase().includes(browserQuery)).map(asset=><article key={asset.id} className="hm23-audio-asset">
              <strong title={asset.name}>{asset.name}</strong><small>{clock(asset.durationSeconds)} · {asset.channels===1?'Mono':'Stereo'} · {asset.recorded?'Recorded':'Imported'}</small>
              <svg viewBox="0 0 200 46" preserveAspectRatio="none" aria-label="Waveform preview"><path d={waveformPath(asset.waveform)} /></svg>
              <div className="hm23-audio-library-actions">
                <button onClick={()=>appendAudioToArrangement(asset,transportRef.current?.positionBeat??beat,selectedTrack?.instrument==='audio'?selectedTrack.id:undefined)}>Add clip</button>
                <button onClick={()=>void saveAudioSource(asset)}>Save WAV</button>
                <button onClick={()=>relinkAudio(asset)}>Relink</button>
              </div>
            </article>)}
            {!(project.audioAssets??[]).length&&<p>No audio imported yet. Import WAV/MP3 or record your microphone to start.</p>}
          </section>}
          {browserPane==='loops'&&<section className="hm21-library-start hm21-coming-soon"><LoopIcon/>
            <h3>Loops</h3><p>Import a loop as an audio clip and duplicate it in the arrangement. Automatic tempo matching is not implemented.</p>
            <button onClick={openAudioImport}><Waves fontSize="small"/> Import a loop</button>
          </section>}
          {browserPane === 'presets' && <section className="hm21-presets-sidebar"><strong>Real instrument presets</strong><p>Search, favorite and audition {allPresets.length} installed SoundFont presets in the full instrument browser.</p><button onClick={() => setShowSoundFontChooser(true)}><Piano fontSize="small"/> Browse instruments</button><small>{filteredPresets.length} matching your current search</small></section>}
        </aside>

        {!dock.floating.browser && isPanelShown('browser') && <div className="hm20-side-splitter hm20-left-splitter" role="separator" tabIndex={0}
          aria-label="Resize library panel" aria-orientation="vertical" onPointerDown={event => sizes.beginSide('browser',event)}
          onKeyDown={event => {if(event.key==='ArrowLeft'||event.key==='ArrowRight'){event.preventDefault();sizes.adjustSide('browser',event.key==='ArrowRight'?20:-20);}}}/>}
        <main ref={centerPanelRef} className={`hm14-center hm21-center hm21-mode-${mode === 'Arrange' ? 'compose' : mode.toLowerCase().replace(/ /g, '-')} hm15-mode-${mode.toLowerCase().replace(/ /g, '-')}`}>

          <nav className="hm14-mode-tabs hm21-mode-tabs" role="tablist" aria-label="Music Studio views">
            {(['Arrange', 'Piano Roll', 'Mixer', 'Sound Design'] as const).map(tab => <button key={tab} role="tab"
              aria-selected={mode === tab} className={mode === tab ? 'hm14-mode-tab hm14-mode-tab-active' : 'hm14-mode-tab'}
              onClick={() => switchMode(tab)} title={tab === 'Arrange' ? 'Compose using Arrangement and Piano Roll' : tab === 'Piano Roll' ? 'Focus on MIDI editing' : tab === 'Mixer' ? 'Mix and master tracks' : 'Edit instrument sound'}>
              {tab === 'Arrange' ? <QueueMusic fontSize="small" /> : tab === 'Piano Roll' ? <Piano fontSize="small" /> : tab === 'Mixer' ? <Tune fontSize="small" /> : <GraphicEq fontSize="small" />}
              <span>{tab === 'Arrange' ? 'Compose' : tab}</span>
            </button>)}
          </nav>
          <div className="hm21-context-bar">
            <div className="hm21-context-description"><strong>{mode === 'Arrange' ? 'Composition' : mode === 'Piano Roll' ? 'Piano Roll' : mode === 'Mixer' ? 'Mixer & Master' : 'Instrument Workshop'}</strong>
              <span>{mode === 'Arrange' ? 'Arrange your patterns and compose below' : mode === 'Piano Roll' ? 'Focus on melody, rhythm and expression' : mode === 'Mixer' ? 'Balance, route and polish your tracks' : 'Explore your imported instruments and shape their sound'}</span>
            </div>
            <div className="hm21-context-actions">
              <button className="hm21-context-button" aria-pressed={isPanelShown('browser')} onClick={() => toggleSidebar('browser')}><LibraryMusic fontSize="small"/> Library</button>
              <button className="hm21-context-button" onClick={() => setShowSoundFontChooser(true)}><Piano fontSize="small"/> Instruments</button>
              <button className="hm21-context-button" aria-pressed={isPanelShown('inspector')} onClick={() => toggleSidebar('inspector')}><Tune fontSize="small"/> Inspector</button>
              {mode === 'Arrange' && <button className="hm21-context-button" onClick={() => switchMode('Mixer')}><Equalizer fontSize="small"/> Mixer</button>}
              {mode === 'Piano Roll' && <button className="hm21-context-button" onClick={() => switchMode('Arrange')}><QueueMusic fontSize="small"/> Arrangement</button>}
            </div>
          </div>

          {isPanelShown('arrange') && (mode === 'Arrange' || Boolean(dock.floating.arrange)) && (
            <section className={panelClasses('arrange', 'hm14-panel hm14-arrange-panel')} style={floatStyle('arrange')} onPointerDown={() => dock.bringForward('arrange')}>
              <div className="hm14-panel-head"><div><strong>Arrange</strong><span>{project.tracks.length} tracks • {Math.ceil(visibleBeats / bar)} bars visible</span></div><div className="hm14-mini-wave"><WaveStrip phase={wavePhase} /></div>{panelCommands('arrange')}</div>
              <div className="hm14-arrange-body">
                <div className="hm14-ruler" style={{ width: gridWidth + 220 }}>
                  <div className="hm14-ruler-spacer" />
                  <div className="hm14-ruler-scale hm15-scrub-ruler" style={{ width: gridWidth }} onPointerDown={beginScrub} onPointerMove={continueScrub} onPointerUp={finishScrub} onPointerCancel={finishScrub}>{Array.from({ length: bars + 1 }, (_, index) => <span key={index} className="hm14-ruler-major" style={{ left: `${index * bar * pxBeat}px` }}>{index + 1}</span>)}</div>
                </div>
                <div className="hm14-track-lanes">
                  {project.tracks.map((track, index) => <div key={track.id} className="hm14-track-row">
                    <div className="hm14-track-summary" onClick={() => { setSelectedTrackId(track.id); setInspectorTab('track'); }}>
                      <div className="hm14-track-badge" style={{ background: track.color }}>{index + 1}</div>
                      <div className="hm14-track-copy"><strong>{track.name}</strong><small>{track.presetName ?? findPresetName(project.soundfonts, track.soundfont, track.bank, track.preset)}</small></div>
                      <div className="hm14-track-toggles"><button aria-pressed={track.mute} onClick={event => { event.stopPropagation(); updateTrack(track.id, { mute: !track.mute }); }}>M</button><button aria-pressed={track.solo} onClick={event => { event.stopPropagation(); updateTrack(track.id, { solo: !track.solo }); }}>S</button><button aria-pressed={track.armed} onClick={event => { event.stopPropagation(); updateTrack(track.id, { armed: !track.armed }); }}>R</button></div>
                    </div>
                    <div className="hm14-track-lane" style={{ width: gridWidth }} onDoubleClick={event => {
                      if (event.target !== event.currentTarget) return;
                      const rect = event.currentTarget.getBoundingClientRect();
                      const laneBeat = Math.floor(((event.clientX - rect.left) / pxBeat) / bar) * bar;
                      if(track.instrument==='audio'){
                        const asset=(project.audioAssets??[])[0];if(asset)appendAudioToArrangement(asset,laneBeat,track.id);
                      }else createPatternAt(track.id, laneBeat);
                    }}>
                      {Array.from({ length: bars }, (_, value) => <span key={value} className="hm14-lane-bar" style={{ left: `${value * bar * pxBeat}px` }} />)}
                      {track.patterns.map(pattern => <button key={pattern.id} className={pattern.id === selectedPattern?.id ? 'hm14-clip hm14-clip-active hm15-draggable-clip' : 'hm14-clip hm15-draggable-clip'} style={{ left: `${pattern.start * pxBeat}px`, width: `${Math.max(40, pattern.length * pxBeat - 4)}px`, borderColor: track.color, background: `color-mix(in srgb, ${track.color} 24%, #141a31)` }}
                        title="Drag clip to move · drag right edge to resize" onPointerDown={event => beginPatternGesture(event, track.id, pattern, 'move')}
                        onClick={() => choosePattern(track.id, pattern.id)} onDoubleClick={() => { choosePattern(track.id, pattern.id); setMode('Piano Roll'); }}><span>{pattern.name}</span><small>{pattern.notes.length} notes</small><span className="hm15-clip-resize" onPointerDown={event => beginPatternGesture(event, track.id, pattern, 'resize')}/></button>)}
                      {(track.audioClips??[]).map(clip=>{
                        const asset=(project.audioAssets??[]).find(item=>item.id===clip.assetId);
                        const lengthBeats=(clip.sourceOutSec-clip.sourceInSec)*project.bpm/60;
                        return <button key={clip.id} type="button" className={selectedAudioClip?.id===clip.id?'hm23-audio-clip hm23-audio-clip-selected':'hm23-audio-clip'}
                          title={`${asset?.name??'Missing audio'} · Drag to move · Select to trim or split`}
                          style={{left:`${clip.startBeat*pxBeat}px`,width:`${Math.max(28,lengthBeats*pxBeat-3)}px`,borderColor:track.color}}
                          onPointerDown={event=>beginAudioMove(event,track.id,clip)}
                          onClick={()=>{setSelectedTrackId(track.id);setSelectedAudioClipId(clip.id);setInspectorTab('clip');}}>
                          <svg viewBox="0 0 200 46" preserveAspectRatio="none" aria-hidden="true"><path d={waveformPath(asset?clipWaveformPeaks(asset.waveform,asset.durationSeconds,clip):[])} /></svg>
                          <span>{asset?.name??'Missing audio'}</span>
                        </button>;
                      })}
                      {track.instrument==='audio'
                        ? <button className="hm14-add-clip" style={{left:`${Math.max(6,Math.max(0,...(track.audioClips??[]).map(c=>c.startBeat+(c.sourceOutSec-c.sourceInSec)*project.bpm/60))*pxBeat+8)}px`}}
                            onClick={()=>{const asset=(project.audioAssets??[])[0];if(asset)appendAudioToArrangement(asset,beat,track.id);else setBrowserPane('samples');}} title="Add imported audio clip"><Add fontSize="small"/></button>
                        : <button className="hm14-add-clip" style={{ left: `${Math.max(6, (track.patterns.length ? Math.max(...track.patterns.map(pattern => pattern.start + pattern.length)) : 0) * pxBeat + 8)}px` }} onClick={() => createPatternAt(track.id, beat)}><Add fontSize="small" /></button>}
                    </div>
                  </div>)}
                  <div className="hm14-playhead hm15-playhead" style={{ left: `${220 + beat * pxBeat}px` }} aria-hidden="true"><span /></div>
                </div>
              </div>
              <div className="hm14-panel-foot"><span>Drag the ruler to scrub and clips to move/resize. Double-click empty lanes to add patterns.</span><span>{fmtBars(projectLengthBeats(project), bar)}</span></div>
            </section>
          )}

          {mode==='Arrange' && isPanelShown('arrange') && isPanelShown('piano') && !dock.floating.arrange && !dock.floating.piano &&
            <div className="hm20-stack-splitter" role="separator" tabIndex={0} aria-label="Resize arrangement and piano roll" aria-orientation="horizontal"
              onPointerDown={event=>sizes.beginStack('arrange',event)}
              onKeyDown={event=>{if(event.key==='ArrowUp'||event.key==='ArrowDown'){event.preventDefault();sizes.adjustStack('arrange',event.key==='ArrowDown'?3:-3);}}}/>}
          {isPanelShown('piano') && (mode === 'Arrange' || mode === 'Piano Roll' || Boolean(dock.floating.piano)) && (
            <section className={panelClasses('piano', 'hm14-panel hm14-piano-panel')} style={floatStyle('piano')} onPointerDown={() => dock.bringForward('piano')}>
              <div className="hm14-panel-head">
                <div><strong>Piano Roll — {selectedTrack?.name ?? 'Select a track'}</strong><span>{selectedPattern ? `${selectedPattern.name} • ${currentNoteCount} notes • ${NOTE_NAMES[scaleRoot]} ${scaleMode.replace(/-/g,' ')} guide` : 'Select a pattern to edit notes'}</span></div>
                <div className="hm14-inline-controls">{panelCommands('piano')}<button className="hm14-tool-button" onClick={() => selectedTrack && previewSingleNote(selectedTrack, 60)}><RadioButtonChecked fontSize="small" /></button><button className="hm14-tool-button" title="Delete selected MIDI note" onClick={() => setNoteAction('delete')} disabled={!activeNoteIds.length}><DeleteOutline fontSize="small" /></button><button className="hm14-tool-button" title="Duplicate selected MIDI note" onClick={() => setNoteAction('duplicate')} disabled={!activeNoteIds.length}><ContentCopy fontSize="small" /></button><label>Snap <select value={snap} onChange={event => setSnap(Number(event.target.value) as (typeof SNAP_OPTIONS)[number])}>{SNAP_OPTIONS.map(value => <option key={value} value={value}>{value >= 1 ? value : `1/${1 / value}`}</option>)}</select></label></div>
              </div>
              {selectedPattern && selectedTrack && <div className="hm21-composer-toggle-row">
                <span>{activeNoteIds.length} notes selected</span>
                <button type="button" aria-expanded={showCompositionTools} onClick={() => setShowCompositionTools(previous => !previous)}>
                  <AutoAwesome fontSize="small"/> {showCompositionTools ? 'Hide composer tools' : 'Chord, scale & timing tools'}
                </button>
                <button type="button" disabled={!activeNoteIds.length} onClick={copyNotes}>Copy</button>
                <button type="button" disabled={!noteClipboard.current.notes.length} onClick={pasteNotes}>Paste</button>
                <button type="button" disabled={!activeNoteIds.length} onClick={() => applyComposition(p => quantizeSelectedNotes(p, activeNoteIds, snap, 1, false))}>Quantize</button>
              </div>}
              {selectedPattern && selectedTrack && showCompositionTools && <div className="hm20-composer-toolbar hm21-composer-toolbar" role="toolbar" aria-label="MIDI composition tools">
                <div className="hm20-composer-group"><span className="hm20-composer-counter">{activeNoteIds.length} selected</span>
                  <button onClick={()=>{const ids=selectedPattern.notes.map(n=>n.id);setSelectedNoteIds(ids);setSelectedNoteId(ids.at(-1)??'');}}>Select All</button>
                  <button disabled={!activeNoteIds.length} onClick={copyNotes}>Copy</button>
                  <button disabled={!noteClipboard.current.notes.length} onClick={pasteNotes}>Paste</button>
                </div>
                <div className="hm20-composer-group"><strong>Timing</strong>
                  <label title="Percentage of movement toward the nearest beat">Strength <input type="number" min="0" max="100" step="10" value={quantizeStrength} onChange={event=>setQuantizeStrength(clamp(Number(event.target.value),0,100))}/>%</label>
                  <button disabled={!activeNoteIds.length} onClick={()=>applyComposition(p=>quantizeSelectedNotes(p,activeNoteIds,snap,quantizeStrength/100,false))}>Quantize</button>
                  <button disabled={!activeNoteIds.length} title="Quantize note beginnings and lengths" onClick={()=>applyComposition(p=>quantizeSelectedNotes(p,activeNoteIds,snap,quantizeStrength/100,true))}>+ Length</button>
                </div>
                <div className="hm20-composer-group"><strong>Transpose</strong>
                  {([-12,-1,1,12] as const).map(semitones=><button key={semitones} disabled={!activeNoteIds.length} onClick={()=>applyComposition(p=>transposeSelectedNotes(p,activeNoteIds,semitones))}>{semitones>0?'+':''}{semitones}</button>)}
                </div>
                <div className="hm20-composer-group"><strong>Scale</strong>
                  <select aria-label="Scale root" value={scaleRoot} onChange={event=>setScaleRoot(Number(event.target.value))}>{NOTE_NAMES.map((name,index)=><option key={name} value={index}>{name}</option>)}</select>
                  <select aria-label="Scale type" value={scaleMode} onChange={event=>setScaleMode(event.target.value as MusicScale)}>{(Object.keys(MUSIC_SCALE_STEPS) as MusicScale[]).map(id=><option key={id} value={id}>{id.replace(/-/g,' ')}</option>)}</select>
                  <button disabled={!activeNoteIds.length} onClick={()=>applyComposition(p=>scaleSelectedNotes(p,activeNoteIds,scaleRoot,scaleMode))}>Conform</button>
                </div>
                <div className="hm20-composer-group"><strong>Chord</strong>
                  <select aria-label="Chord type" value={chordKind} onChange={event=>setChordKind(event.target.value as MusicChord)}>{(Object.keys(MUSIC_CHORD_INTERVALS) as MusicChord[]).map(name=><option key={name} value={name}>{name}</option>)}</select>
                  <select aria-label="Chord octave" value={chordOctave} onChange={event=>setChordOctave(Number(event.target.value))}>{[2,3,4,5,6].map(o=><option key={o} value={o}>Oct {o}</option>)}</select>
                  <button onClick={insertChord}>Insert</button>
                </div>
                <div className="hm20-composer-group"><strong>Arpeggio</strong>
                  <select aria-label="Arpeggio direction" value={arpeggioDirection} onChange={event=>setArpeggioDirection(event.target.value as ArpeggioDirection)}><option value="up">Up</option><option value="down">Down</option><option value="up-down">Up / down</option></select>
                  <select aria-label="Arpeggio cycles" value={arpCycles} onChange={event=>setArpCycles(Number(event.target.value))}>{[1,2,4,8].map(value=><option key={value} value={value}>{value}×</option>)}</select>
                  <label>Gate <input aria-label="Arpeggio gate percent" type="number" min="10" max="100" step="5" value={arpGate} onChange={event=>setArpGate(clamp(Number(event.target.value),10,100))}/>%</label>
                  <button disabled={!activeNoteIds.length} onClick={insertArpeggio}>Generate</button>
                </div>
                <div className="hm20-composer-group"><strong>Velocity</strong>
                  <button disabled={!activeNoteIds.length} onClick={()=>applyComposition(p=>velocitySelectedNotes(p,activeNoteIds,.8))}>−20%</button>
                  <button disabled={!activeNoteIds.length} onClick={()=>applyComposition(p=>velocitySelectedNotes(p,activeNoteIds,1.2))}>+20%</button>
                </div>
                <div className="hm20-composer-group"><strong>Zoom</strong>
                  <input type="range" aria-label="Timeline zoom" min="24" max="96" step="6" value={pxBeat} onChange={event=>setPxBeat(Number(event.target.value))}/>
                  <span className="hm20-composer-counter">{pxBeat}px/beat</span>
                </div>
              </div>}
              {selectedPattern && selectedTrack ? (
                <div className="hm14-piano-body" ref={pianoBodyRef}>
                  <div className="hm14-keyboard">{PIANO_KEYS.map(pitch => <div key={pitch} className={isBlackKey(pitch) ? 'hm14-key hm14-key-black' : 'hm14-key'}>{!isBlackKey(pitch) ? pitchName(pitch) : ''}</div>)}</div>
                  <div className="hm14-notes-stage">
                    <div className="hm14-notes-grid" style={{ width: Math.max(760, selectedPattern.length * pxBeat) }}>
                      {PIANO_KEYS.map(pitch => <div key={pitch} className={`hm14-note-row ${selectedTrack.instrument !== 'drums' && !MUSIC_SCALE_STEPS[scaleMode].includes(((pitch-scaleRoot)%12+12)%12) ? 'hm20-note-out-of-scale' : 'hm20-note-in-scale'}`} onClick={event => {
                        if (noteGesture.current) return;
                        const rect = event.currentTarget.getBoundingClientRect();
                        const noteBeat = clamp(Math.floor(((event.clientX - rect.left) / pxBeat) / snap) * snap, 0, Math.max(0, selectedPattern.length - snap));
                        const next = toggleDrumStep(selectedPattern, pitch, noteBeat, snap, () => crypto.randomUUID());
                        update(setMusicNotes(project, selectedTrack.id, selectedPattern.id, next.notes));
                        const added = next.notes.find(note => note.pitch === pitch && Math.abs(note.beat - noteBeat) < 0.001);
                        if (added) { setSelectedNoteId(added.id); setSelectedNoteIds([added.id]); void previewSingleNote(selectedTrack, pitch, added.velocity, added.length); }
                      }}>
                        {selectedPattern.notes.filter(note => note.pitch === pitch).map(note => <span key={note.id} className={`hm14-midi-note hm15-editable-note ${selectedNoteSet.has(note.id) ? 'hm15-selected-note' : ''}`}
                          style={{ left: `${note.beat * pxBeat}px`, width: `${Math.max(6, note.length * pxBeat - 2)}px`, background: selectedTrack.color }}
                          title={`${pitchName(pitch)} • drag to move, drag right handle to resize • velocity ${Math.round(note.velocity * 127)}`}
                          onPointerDown={event => beginNoteGesture(event, note, 'move')} onClick={event => event.stopPropagation()} onDoubleClick={event => { event.stopPropagation(); setSelectedNoteId(note.id); setSelectedNoteIds([note.id]); }}>
                          <span className="hm15-note-resize" title="Resize MIDI note" onPointerDown={event => beginNoteGesture(event, note, 'resize-end')} />
                        </span>)}
                      </div>)}
                      <div className="hm14-note-playhead" style={{ left: `${Math.max(0, beat - selectedPattern.start) * pxBeat}px` }} />
                    </div>
                    <div className="hm14-velocity-lane" aria-label="MIDI note velocities">{selectedPattern.notes.map(note => <button key={`${note.id}-velocity`} className={selectedNoteSet.has(note.id) ? 'hm15-velocity-bar hm15-velocity-selected' : 'hm15-velocity-bar'}
                      title={`${pitchName(note.pitch)} velocity ${Math.round(note.velocity * 127)} • drag vertically to adjust`}
                      aria-label={`Edit velocity of ${pitchName(note.pitch)}`}
                      style={{ left: `${note.beat * pxBeat + 4}px`, height: `${Math.max(12, note.velocity * 48)}px`, background: selectedTrack.color }}
                      onPointerDown={event => beginNoteGesture(event, note, 'velocity')} />)}</div>
                  </div>
                </div>
              ) : <div className="hm14-empty-state hm21-empty-piano"><Piano /><h3>Start composing</h3><p>Add a pattern to {selectedTrack?.name ?? 'your first track'} and the Piano Roll will be ready to edit.</p>
                <button type="button" onClick={() => selectedTrack && createPatternAt(selectedTrack.id, Math.floor(beat / bar) * bar)} disabled={!selectedTrack}><Add fontSize="small"/> Create MIDI pattern</button>
              </div>}
              {selectedPattern && selectedTrack?.instrument === 'drums' && <div className="hm15-drums" aria-label="16-step drum sequencer">
                <strong>Drum steps</strong><span>16 steps per bar · click a cell to toggle</span>
                <div className="hm15-drum-grid">{DRUM_KEYS.map(drum => <div key={drum.pitch} className="hm15-drum-row"><span>{drum.name}</span>
                  {Array.from({ length: 16 }, (_, i) => {
                    const position = i * (bar / 16), active = selectedPattern.notes.some(note => note.pitch === drum.pitch && Math.abs(note.beat - position) < .001);
                    return <button key={i} aria-label={`${drum.name} step ${i + 1}`} aria-pressed={active}
                      className={active ? 'hm15-drum-step hm15-drum-active' : 'hm15-drum-step'} onClick={() => {
                        const result = toggleDrumStep(selectedPattern, drum.pitch, position, bar / 16, () => crypto.randomUUID());
                        update(setMusicNotes(project, selectedTrack.id, selectedPattern.id, result.notes));
                        if (!active) void previewSingleNote(selectedTrack, drum.pitch, 0.85, bar / 16);
                      }} />;
                  })}</div>)}</div>
              </div>}
            </section>
          )}

          {isPanelShown('mixer') && (mode === 'Mixer' || Boolean(dock.floating.mixer)) && (
            <section className={panelClasses('mixer', 'hm14-panel hm14-mixer-panel')} style={floatStyle('mixer')} onPointerDown={() => dock.bringForward('mixer')}>
              <div className="hm14-panel-head"><div><strong>Mixer</strong><span>{project.tracks.length} channels + buses</span></div>{panelCommands('mixer')}<button className="hm14-soft-button" onClick={() => { if (project.tracks.length >= 128) return; const track = newMusicTrack(`Instrument ${project.tracks.length + 1}`, 'soundfont', project.tracks.length); update({ ...project, tracks: [...project.tracks, track] }); setSelectedTrackId(track.id); }} disabled={project.tracks.length >= 128}><Add fontSize="small" /> Add Channel</button></div>
              <div className="hm22-mixer-layout">
              <div className="hm14-mixer-strip-list">
                {project.tracks.map(track => {
                  const effects = track.effects.slice(0, 4);
                  return <div key={track.id} className={track.id === selectedTrack?.id ? 'hm14-mixer-strip hm14-mixer-strip-active' : 'hm14-mixer-strip'} style={{ '--track-color': track.color } as CSSProperties} onClick={() => { setSelectedTrackId(track.id); setInspectorTab('track'); }}>
                    <div className="hm14-strip-title"><span className="hm14-strip-swatch" style={{ background: track.color }} /><strong>{track.name}</strong></div>
                    <div className="hm14-strip-effects">{effects.map(effect => <span key={effect.id} style={{opacity:effect.enabled?1:.38}}>{EFFECT_LABELS[effect.type]}</span>)}{track.effects.length>effects.length&&<span>+{track.effects.length-effects.length}</span>}</div>
                    <div className="hm14-meter hm22-meter" title="Live RMS and sample peak levels"><span style={{ height: `${Math.round((meterLevels[track.id] ?? 0) * 90)}%` }} /><span style={{ height: `${Math.round((meterPeaks[track.id] ?? 0) * 90)}%` }} /></div><small className="hm22-meter-label">RMS / Peak</small>
                    <label>Level <input type="range" aria-label={`${track.name} level`} min="0" max="2" step="0.01" value={track.volume}
                      onPointerDown={()=>beginMixerGesture(`${track.id}:volume`)} onPointerUp={finishMixerGesture} onPointerCancel={finishMixerGesture}
                      onChange={event => updateTrack(track.id, { volume: Number(event.target.value) })} /></label>
                    <div className="hm14-strip-pan">L <input aria-label={`${track.name} pan`} type="range" min="-1" max="1" step="0.05" value={track.pan}
                      onPointerDown={()=>beginMixerGesture(`${track.id}:pan`)} onPointerUp={finishMixerGesture} onPointerCancel={finishMixerGesture}
                      onChange={event => updateTrack(track.id, { pan: Number(event.target.value) })} /> R</div>
                    <div className="hm14-strip-toggles"><button aria-pressed={track.mute} onClick={event => { event.stopPropagation(); updateTrack(track.id, { mute: !track.mute }); }}>M</button><button aria-pressed={track.solo} onClick={event => { event.stopPropagation(); updateTrack(track.id, { solo: !track.solo }); }}>S</button><button aria-pressed={track.armed} onClick={event => { event.stopPropagation(); updateTrack(track.id, { armed: !track.armed }); }}>R</button></div>
                  </div>;
                })}
                {['Aux Reverb', 'Aux Delay', 'Master'].map((name, index) => <div key={name} className="hm14-mixer-strip hm14-mixer-strip-bus"><div className="hm14-strip-title"><Equalizer fontSize="small" /><strong>{name}</strong></div><div className="hm14-meter hm22-meter" title="Actual audio RMS and sample peak"><span style={{ height: `${Math.round((meterLevels[index===0?'aux-a':index===1?'aux-b':'master']??0)*90)}%` }} /><span style={{ height: `${Math.round((meterPeaks[index===0?'aux-a':index===1?'aux-b':'master']??0)*90)}%` }} /></div><small className="hm22-meter-label">RMS / Peak</small>{name==='Master'&&<output className={meterPeaks.master>.98?'hm22-peak-warning':'hm22-peak-readout'} aria-label="Master sample peak dBFS">{meterPeaks.master>0?`${(20*Math.log10(meterPeaks.master)).toFixed(1)} dBFS`:'−∞ dBFS'}</output>}<div className="hm14-strip-effects"><span>{name === 'Master' ? (project.mastering?.limiterEnabled===false?'Limiter bypassed':'Limiter on') : name.includes('Reverb') ? 'Wet return' : 'Echo return'}</span></div></div>)}
              </div>
              <MixerProcessingPanel projectId={project.id} track={selectedTrack ?? null}
                mastering={project.mastering ?? DEFAULT_MASTERING} aux={project.aux ?? DEFAULT_AUX}
                onTrack={patch=>selectedTrack&&updateTrack(selectedTrack.id,patch)}
                onMaster={mastering=>update({...project,mastering})}
                onAux={aux=>update({...project,aux})}
                onGestureStart={beginMixerGesture} onGestureEnd={finishMixerGesture}/>
              </div>
            </section>
          )}

          {isPanelShown('design') && (mode === 'Sound Design' || Boolean(dock.floating.design)) && (
            <section className={panelClasses('design', 'hm14-panel hm14-design-panel')} style={floatStyle('design')} onPointerDown={() => dock.bringForward('design')}>
              <div className="hm14-panel-head"><div><strong>Sound Design</strong><span>Shape instrument response, routing and insert effects.</span></div>{panelCommands('design')}</div>
              <div className="hm21-design-stage">
                <section className="hm21-design-feature"><span className="hm21-design-eyebrow">Selected track</span>
                  <h3>{selectedTrack?.name ?? 'Choose a track'}</h3><p>{selectedTrack?.presetName ?? 'No instrument assigned yet'}</p>
                  <div className="hm21-design-actions"><button onClick={() => setShowSoundFontChooser(true)}><Album fontSize="small"/> Browse SoundFonts</button>
                    <button onClick={() => selectedTrack && void previewSingleNote(selectedTrack, selectedTrack.instrument === 'drums' ? 36 : 60)} disabled={!selectedTrack || !loadedSoundFonts.includes(selectedTrack.soundfont ?? '')}><PlayArrow fontSize="small"/> Audition</button></div>
                </section>
                <section className="hm21-design-feature"><span className="hm21-design-eyebrow">Voice & expression</span><h3>Instrument shaping</h3>
                  {selectedTrack && <><div className="hm21-design-inline">Attack <input type="range" aria-label="Sound Design attack" min="0" max="4000" step="10" value={selectedTrack.envelope.attackMs} onChange={event => updateTrack(selectedTrack.id, {envelope: {...selectedTrack.envelope,attackMs:Number(event.target.value)}})}/><span>{Math.round(selectedTrack.envelope.attackMs)} ms</span></div>
                    <div className="hm21-design-inline">Sustain <input type="range" aria-label="Sound Design sustain" min="0" max="1" step="0.01" value={selectedTrack.envelope.sustain} onChange={event => updateTrack(selectedTrack.id, {envelope: {...selectedTrack.envelope,sustain:Number(event.target.value)}})}/><span>{Math.round(selectedTrack.envelope.sustain*100)}%</span></div>
                    <div className="hm21-design-inline">Cutoff <input type="range" aria-label="Sound Design filter cutoff" min="40" max="20000" step="10" value={selectedTrack.filter.cutoffHz} onChange={event => updateTrack(selectedTrack.id, {filter: {...selectedTrack.filter,cutoffHz:Number(event.target.value)}})}/><span>{Math.round(selectedTrack.filter.cutoffHz)} Hz</span></div></>}
                </section>
                <section className="hm21-design-feature"><span className="hm21-design-eyebrow">Signal chain</span><h3>Track effects</h3>
                  <div className="hm21-effect-chips">{selectedTrack?.effects.length ? selectedTrack.effects.map(effect => <span key={effect.id}>{EFFECT_LABELS[effect.type]} {effect.enabled?'':'(off)'}</span>) : <span>No effects</span>}</div>
                  <p>Use the Inspector to enable inserts, route sends, and fine-tune the ADSR envelope.</p>
                </section>
              </div>
            </section>
          )}
        </main>

        {!dock.floating.inspector && isPanelShown('inspector') && <div className="hm20-side-splitter hm20-right-splitter" role="separator" tabIndex={0}
          aria-label="Resize inspector panel" aria-orientation="vertical" onPointerDown={event => sizes.beginSide('inspector',event)}
          onKeyDown={event => {if(event.key==='ArrowLeft'||event.key==='ArrowRight'){event.preventDefault();sizes.adjustSide('inspector',event.key==='ArrowLeft'?20:-20);}}}/>}
        <aside className={panelClasses('inspector', `hm14-sidebar hm14-inspector ${isPanelShown('inspector') ? '' : 'hm15-panel-hidden'}`)} style={floatStyle('inspector')} onPointerDown={() => dock.bringForward('inspector')}>

          <div className="hm14-inspector-head"><Tune fontSize="small" /> Inspector {panelCommands('inspector')}</div>
          <div className="hm14-tab-pills"><button className={inspectorTab === 'track' ? 'hm14-pill hm14-pill-active' : 'hm14-pill'} onClick={() => setInspectorTab('track')}>Track</button><button className={inspectorTab === 'clip' ? 'hm14-pill hm14-pill-active' : 'hm14-pill'} onClick={() => setInspectorTab('clip')} disabled={!selectedPattern&&!selectedAudioClip}>Clip</button></div>
          {inspectorTab === 'track' && currentTrackView ? (
            <div className="hm14-inspector-scroll">
              <section className="hm14-inspector-card">
                <div className="hm14-track-header"><span className="hm14-track-icon" style={{ borderColor: currentTrackView.color }}><Audiotrack fontSize="small" /></span><div><strong>{currentTrackView.name}</strong><small>Track {project.tracks.findIndex(track => track.id === currentTrackView.id) + 1} • {currentTrackView.instrument==='audio'?'Audio':'MIDI'}</small></div></div>
                <label>Name <input value={currentTrackView.name} maxLength={120} onChange={event => updateTrack(currentTrackView.id, { name: event.target.value || 'Track' })} /></label>
                {currentTrackView.instrument==='audio'
                  ? <label>Track type <span>Audio / Samples</span></label>
                  : <label>Instrument <select value={currentTrackView.instrument} onChange={event => updateTrack(currentTrackView.id, { instrument: event.target.value as MusicTrack['instrument'] })}><option value="soundfont">SoundFont Instrument</option><option value="drums">Drum Kit</option></select></label>}
                <div className="hm14-color-swatches">{['#b78cff', '#53b9ff', '#5fd0b3', '#f6c56e', '#ff83d7', '#ff9e7a'].map(color => <button key={color} className={currentTrackView.color === color ? 'hm14-swatch hm14-swatch-active' : 'hm14-swatch'} style={{ background: color }} onClick={() => updateTrack(currentTrackView.id, { color })} />)}</div>
              </section>

              {currentTrackView.instrument!=='audio' && <section className="hm14-inspector-card">
                <h3>Instrument</h3>
                <label>SoundFont <button className="hm16-inspector-sf" onClick={() => setShowSoundFontChooser(true)}><Album fontSize="small" /> {project.soundfonts?.find(font => font.id === currentTrackView.soundfont)?.name ?? 'Choose imported SoundFont'}…</button></label>
                <button className="hm21-inspector-preset" type="button" onClick={() => setShowSoundFontChooser(true)}>
                  <Piano fontSize="small"/><span><strong>{currentTrackView.presetName ?? 'Choose instrument'}</strong><small>Bank {currentTrackView.bank} · Program {currentTrackView.preset} · Browse all presets</small></span>
                </button>
              </section>}

              {currentTrackView.instrument!=='audio' && <section className="hm14-inspector-card">
                <h3>Envelope (ADSR)</h3>
                <EnvelopePreview envelope={currentTrackView.envelope} />
                <div className="hm14-adsr-grid">
                  <label>A <input type="number" min={0} max={4000} value={Math.round(currentTrackView.envelope.attackMs)} onChange={event => updateTrack(currentTrackView.id, { envelope: { ...currentTrackView.envelope, attackMs: clamp(Number(event.target.value), 0, 4000) } })} /><small>{Math.round(currentTrackView.envelope.attackMs)} ms</small></label>
                  <label>D <input type="number" min={10} max={8000} value={Math.round(currentTrackView.envelope.decayMs)} onChange={event => updateTrack(currentTrackView.id, { envelope: { ...currentTrackView.envelope, decayMs: clamp(Number(event.target.value), 10, 8000) } })} /><small>{Math.round(currentTrackView.envelope.decayMs)} ms</small></label>
                  <label>S <input type="number" min={0} max={1} step={0.01} value={currentTrackView.envelope.sustain} onChange={event => updateTrack(currentTrackView.id, { envelope: { ...currentTrackView.envelope, sustain: clamp(Number(event.target.value), 0, 1) } })} /><small>{Math.round(currentTrackView.envelope.sustain * 100)}%</small></label>
                  <label>R <input type="number" min={20} max={12000} value={Math.round(currentTrackView.envelope.releaseMs)} onChange={event => updateTrack(currentTrackView.id, { envelope: { ...currentTrackView.envelope, releaseMs: clamp(Number(event.target.value), 20, 12000) } })} /><small>{(currentTrackView.envelope.releaseMs / 1000).toFixed(2)} s</small></label>
                </div>
              </section>}

              {currentTrackView.instrument!=='audio' && <section className="hm14-inspector-card">
                <h3>Filter</h3>
                <label>Type <select value={currentTrackView.filter.type} onChange={event => updateTrack(currentTrackView.id, { filter: { ...currentTrackView.filter, type: event.target.value as MusicTrack['filter']['type'] } })}><option value="lowpass">Low-pass (24 dB)</option><option value="highpass">High-pass</option><option value="bandpass">Band-pass</option><option value="notch">Notch</option></select></label>
                <div className="hm14-knob-grid">
                  <label>Cutoff <input type="range" min={40} max={20000} step={10} value={currentTrackView.filter.cutoffHz} onChange={event => updateTrack(currentTrackView.id, { filter: { ...currentTrackView.filter, cutoffHz: Number(event.target.value) } })} /><small>{(currentTrackView.filter.cutoffHz / 1000).toFixed(1)} kHz</small></label>
                  <label>Resonance <input type="range" min={0.1} max={2} step={0.01} value={currentTrackView.filter.resonance} onChange={event => updateTrack(currentTrackView.id, { filter: { ...currentTrackView.filter, resonance: Number(event.target.value) } })} /><small>{currentTrackView.filter.resonance.toFixed(2)}</small></label>
                </div>
              </section>}

              {currentTrackView.instrument==='audio'&&<section className="hm14-inspector-card hm23-track-audio-tools">
                <h3>Audio Tools</h3><p>{(currentTrackView.audioClips??[]).length} audio clips · effects and routing use the same mixer as MIDI.</p>
                <button onClick={openAudioImport}><Waves fontSize="small"/> Import audio</button>
                <button onClick={()=>void toggleMicrophoneRecording()} disabled={audioBusy}><FiberManualRecord fontSize="small"/>{recording?'Stop Recording':'Record Microphone'}</button>
                {currentTrackView.frozenFromTrackId&&<button onClick={unfreezeSelectedTrack}>Unfreeze MIDI Track</button>}
              </section>}
              {currentTrackView.instrument!=='audio'&&<section className="hm14-inspector-card hm23-track-audio-tools">
                <h3>MIDI to Audio</h3><button onClick={()=>void freezeSelectedTrack()} disabled={audioBusy}>Freeze track to WAV stem</button>
                <p>The original MIDI remains editable and muted until you unfreeze it.</p>
              </section>}
              <section className="hm14-inspector-card">
                <div className="hm14-inspector-section-head"><h3>Effects (Inserts)</h3><button onClick={() => switchMode('Mixer')}>Edit rack</button><button onClick={() => {
                  const available = INSERT_EFFECT_TYPES.find(effect => !currentTrackView.effects.some(entry => entry.type === effect)) ?? 'chorus';
                  updateTrack(currentTrackView.id, { effects: [...currentTrackView.effects, { id: crypto.randomUUID(), type: available, enabled: true }] });
                }}>+ Add Effect</button></div>
                <div className="hm14-effects-list">
                  {currentTrackView.effects.map(effect => <div key={effect.id} className="hm14-effect-row"><label><input type="checkbox" checked={effect.enabled} onChange={event => updateTrack(currentTrackView.id, { effects: currentTrackView.effects.map(entry => entry.id === effect.id ? { ...entry, enabled: event.target.checked } : entry) })} /> {EFFECT_LABELS[effect.type]}</label><button onClick={() => updateTrack(currentTrackView.id, { effects: currentTrackView.effects.filter(entry => entry.id !== effect.id) })}>✕</button></div>)}
                </div>
              </section>

              <section className="hm14-inspector-card">
                <h3>Routing</h3>
                <label>Output <select value={currentTrackView.output} onChange={event => updateTrack(currentTrackView.id, { output: event.target.value as MusicTrack['output'] })}><option value="master">Master</option><option value="bus-a">Aux Reverb</option><option value="bus-b">Aux Delay</option></select></label>
                <label>Send A <input type="range" min={-36} max={6} step={0.5} value={currentTrackView.sendA} onChange={event => updateTrack(currentTrackView.id, { sendA: Number(event.target.value) })} /><small>{dbFromLinearSend(currentTrackView.sendA)}</small></label>
                <label>Send B <input type="range" min={-36} max={6} step={0.5} value={currentTrackView.sendB} onChange={event => updateTrack(currentTrackView.id, { sendB: Number(event.target.value) })} /><small>{dbFromLinearSend(currentTrackView.sendB)}</small></label>
                <label>Volume <input type="range" min={0} max={2} step={0.01} value={currentTrackView.volume} onChange={event => updateTrack(currentTrackView.id, { volume: Number(event.target.value) })} /><small>{currentTrackView.volume.toFixed(2)}</small></label>
                <label>Pan <input type="range" min={-1} max={1} step={0.05} value={currentTrackView.pan} onChange={event => updateTrack(currentTrackView.id, { pan: Number(event.target.value) })} /><small>{currentTrackView.pan.toFixed(2)}</small></label>
              </section>

              <section className="hm14-inspector-card hm16-automation-card">
                <h3>Automation</h3>
                <p>Keyframes control mixer volume and pan throughout playback and WAV export.</p>
                {(['volume', 'pan', 'sendA', 'sendB'] as const).map(parameter => {
                  const points = currentTrackView.automation?.[parameter] ?? [];
                  const updatePoints = (nextPoints: typeof points) => updateTrack(currentTrackView.id, {
                    automation: { volume: currentTrackView.automation?.volume ?? [], pan: currentTrackView.automation?.pan ?? [], ...currentTrackView.automation, [parameter]: nextPoints },
                  });
                  return <div key={parameter} className="hm16-automation-lane">
                    <div className="hm16-automation-heading"><strong>{parameter === 'volume' ? 'Volume' : parameter==='pan' ? 'Pan' : parameter==='sendA' ? 'Send A' : 'Send B'}</strong><button disabled={points.length >= 4096} onClick={() => updatePoints([...points, { id: crypto.randomUUID(), beat: Math.round(beat * 100) / 100, value: currentTrackView[parameter] }])}>+ Key at playhead</button></div>
                    {points.length ? [...points].sort((a, b) => a.beat - b.beat).map(point => <div className="hm16-keyframe-row" key={point.id}>
                      <label>Beat <input aria-label={`${parameter} automation beat`} type="number" min="0" max="1000000" step="0.25" value={point.beat} onChange={event => updatePoints(points.map(item => item.id === point.id ? { ...item, beat: clamp(Number(event.target.value), 0, 1_000_000) } : item))}/></label>
                      <label>Value <input aria-label={`${parameter} automation value`} type="number" min={parameter === 'pan' ? -1 : parameter === 'volume' ? 0 : -36} max={parameter === 'pan' ? 1 : parameter === 'volume' ? 2 : 6} step="0.05" value={point.value} onChange={event => updatePoints(points.map(item => item.id === point.id ? { ...item, value: clamp(Number(event.target.value), parameter === 'pan' ? -1 : parameter === 'volume' ? 0 : -36, parameter === 'pan' ? 1 : parameter === 'volume' ? 2 : 6) } : item))}/></label>
                      <button aria-label={`Remove ${parameter} keyframe`} title="Remove keyframe" onClick={() => updatePoints(points.filter(item => item.id !== point.id))}>✕</button>
                    </div>) : <small>No keyframes — static mixer value</small>}
                  </div>;
                })}
              </section>
              <section className="hm14-inspector-card hm14-destructive-card">
                <button onClick={() => currentTrackView && createPatternAt(currentTrackView.id, beat)}><Add fontSize="small" /> Add pattern</button>
                <button disabled={project.tracks.length <= 1} onClick={() => {
                  update({ ...project, tracks: project.tracks.filter(track => track.id !== currentTrackView.id) });
                  setSelectedTrackId(project.tracks.find(track => track.id !== currentTrackView.id)?.id ?? '');
                  setSelectedPatternId('');
                }}><DeleteOutline fontSize="small" /> Delete track</button>
              </section>
            </div>
          ) : selectedAudioClip && selectedAudioAsset && selectedTrack?.instrument==='audio' ? (
            <div className="hm14-inspector-scroll hm23-audio-clip-inspector">
              <section className="hm14-inspector-card">
                <h3>Audio Clip</h3><p>{selectedAudioAsset.name}</p>
                <label>Timeline start (beats) <input aria-label="Audio clip start beat" type="number" min={0} step={0.25} value={selectedAudioClip.startBeat}
                  onChange={event=>updateAudioClip(selectedAudioClip.id,moveAudioClip(selectedAudioClip,Number(event.target.value)))}/></label>
                <label>Trim in (seconds) <input aria-label="Audio clip trim in" type="number" min={0} max={selectedAudioClip.sourceOutSec-.01} step={.01} value={selectedAudioClip.sourceInSec}
                  onChange={event=>updateAudioClip(selectedAudioClip.id,trimAudioClip(selectedAudioClip,selectedAudioAsset,'in',Number(event.target.value)))}/></label>
                <label>Trim out (seconds) <input aria-label="Audio clip trim out" type="number" min={selectedAudioClip.sourceInSec+.01} max={selectedAudioAsset.durationSeconds} step={.01} value={selectedAudioClip.sourceOutSec}
                  onChange={event=>updateAudioClip(selectedAudioClip.id,trimAudioClip(selectedAudioClip,selectedAudioAsset,'out',Number(event.target.value)))}/></label>
                <label>Clip gain <input aria-label="Audio clip gain" type="range" min={0} max={2} step={.01} value={selectedAudioClip.gain}
                  onChange={event=>updateAudioClip(selectedAudioClip.id,{...selectedAudioClip,gain:Number(event.target.value)})}/><small>{Math.round(selectedAudioClip.gain*100)}%</small></label>
                <label>Fade in (seconds) <input aria-label="Audio fade in" type="number" min={0} max={selectedAudioClip.sourceOutSec-selectedAudioClip.sourceInSec} step={.01} value={selectedAudioClip.fadeInSec}
                  onChange={event=>updateAudioClip(selectedAudioClip.id,fadeAudioClip(selectedAudioClip,Number(event.target.value),selectedAudioClip.fadeOutSec))}/></label>
                <label>Fade out (seconds) <input aria-label="Audio fade out" type="number" min={0} max={selectedAudioClip.sourceOutSec-selectedAudioClip.sourceInSec} step={.01} value={selectedAudioClip.fadeOutSec}
                  onChange={event=>updateAudioClip(selectedAudioClip.id,fadeAudioClip(selectedAudioClip,selectedAudioClip.fadeInSec,Number(event.target.value)))}/></label>
                <small>Audio keeps its original pitch and playback rate when tempo changes. Waveforms are previews of the original samples.</small>
              </section>
              <section className="hm14-inspector-card hm14-destructive-card">
                <button onClick={splitSelectedAudio}><Waves fontSize="small"/> Split at Playhead</button>
                <button onClick={()=>deleteAudioClip(selectedAudioClip.id)}><DeleteOutline fontSize="small"/> Remove clip</button>
                <button onClick={()=>void saveAudioSource(selectedAudioAsset)}><SaveAlt fontSize="small"/> Save source WAV</button>
              </section>
            </div>
          ) : selectedPattern && selectedTrack ? (
            <div className="hm14-inspector-scroll">
              <section className="hm14-inspector-card">
                <h3>{selectedPattern.name}</h3>
                <label>Name <input value={selectedPattern.name} onChange={event => updatePattern({ name: event.target.value || 'Pattern' })} /></label>
                <label>Start beat <input type="number" min={0} step={snap} value={selectedPattern.start} onChange={event => update(moveMusicPattern(project, selectedTrack.id, selectedPattern.id, Number(event.target.value)))} /></label>
                <label>Length (beats) <input type="number" min={snap} step={snap} value={selectedPattern.length} onChange={event => {
                  const nextLength = Number(event.target.value);
                  if (nextLength > 0 && selectedPattern.notes.every(note => note.beat + note.length <= nextLength)) updatePattern({ length: nextLength });
                }} /></label>
                <p className="hm14-clip-meta">{selectedPattern.notes.length} MIDI notes • {fmtBars(selectedPattern.length, bar)}</p>
              </section>
              <section className="hm14-inspector-card hm14-destructive-card">
                <button onClick={duplicateSelectedPattern}><ContentCopy fontSize="small" /> Duplicate</button>
                <button onClick={deleteSelectedPattern}><DeleteOutline fontSize="small" /> Delete</button>
              </section>
            </div>
          ) : <div className="hm14-empty-inspector"><Tune /><p>Select a track or clip to inspect details.</p></div>}
        </aside>
      </div>
      {!!soundFontMessage && <div className="hm16-feedback-toast" role="status" aria-live="polite"><span>{soundFontMessage}</span><button title="Dismiss message" aria-label="Dismiss message" onClick={() => setSoundFontMessage('')}>✕</button></div>}
      {showSoundFontChooser && <InstrumentBrowser libraries={project.soundfonts ?? []} loadedIds={loadedSoundFonts}
        track={selectedTrack ?? null} importing={importingSoundFont} onClose={() => setShowSoundFontChooser(false)}
        onImport={onImportButton} onRelink={onRelinkBank} onChoose={chooseInstrumentPreset} onAudition={auditionInstrumentPreset} />}
      {showWavDialog && <div className="hm16-overlay-backdrop" role="presentation" onPointerDown={event => { if (event.target === event.currentTarget && !exportingWav) setShowWavDialog(false); }}>
        <section role="dialog" aria-modal="true" aria-label="Export music to WAV" className="hm16-overlay-panel hm16-wav-dialog">
          <header><div><h2>Export Music</h2><p>Render SoundFont instruments and imported or recorded audio through Huelith's mixer.</p></div><button disabled={exportingWav} onClick={() => setShowWavDialog(false)}>✕</button></header>
          <label>PCM bit depth <select value={wavBits} onChange={event => setWavBits(Number(event.target.value) as WavBits)}><option value={16}>16-bit</option><option value={24}>24-bit</option></select></label>
          <label>Sample rate <select value={wavRate} onChange={event => setWavRate(Number(event.target.value) as WavSampleRate)}><option value={44100}>44,100 Hz</option><option value={48000}>48,000 Hz</option></select></label>
          <label>Peak normalize <input type="checkbox" checked={project.mastering?.normalizeWav??false}
            onChange={event=>update({...project,mastering:{...(project.mastering??DEFAULT_MASTERING),normalizeWav:event.target.checked}})}/></label>
          <label>Target peak <input type="number" min="-12" max="-0.1" step="0.1" value={project.mastering?.targetPeakDb??-1}
            onChange={event=>{const value=Number(event.target.value);if(Number.isFinite(value))update({...project,mastering:{...(project.mastering??DEFAULT_MASTERING),targetPeakDb:clamp(value,-12,-.1)}});}}/> dBFS</label>
          {wavBudget && <div className={wavBudget.supported?'hm24-wav-budget':'hm24-wav-budget hm24-wav-budget-warning'} aria-live="polite">
            <strong>{Math.floor(wavBudget.seconds/60)}m {Math.round(wavBudget.seconds%60)}s · {(wavBudget.estimatedBytes/1e6).toFixed(1)} MB estimated</strong>
            <small>{wavBudget.audibleMidiEvents} MIDI events · {wavBudget.audibleAudioClips} audio clips · includes effect tail</small>
            {!wavBudget.supported && <span role="alert">{wavBudget.reason}</span>}
          </div>}
          <p className="hm16-overlay-note">Stereo PCM · Live mixer effects, sends and automation · Optional sample-peak normalization · 8-minute render limit</p>
          <footer><button onClick={() => setShowWavDialog(false)} disabled={exportingWav}>Cancel</button><button onClick={() => void exportWav()} disabled={exportingWav||!wavBudget?.supported}>{exportingWav ? 'Rendering…' : 'Save WAV'}</button></footer>
        </section>
      </div>}
    </div>
  );
}

function EnvelopePreview({ envelope }: { envelope: MusicTrack['envelope'] }) {
  const attack = clamp(envelope.attackMs / 4000, 0.04, 0.28);
  const decay = clamp(envelope.decayMs / 8000, 0.08, 0.28);
  const sustain = clamp(1 - envelope.sustain * 0.7, 0.18, 0.84);
  const release = clamp(envelope.releaseMs / 12000, 0.12, 0.3);
  const releaseStart = 132 + release * 40;
  const releaseEnd = Math.min(176, releaseStart + 18 + release * 22);
  const points = [
    [4, 70],
    [18 + attack * 120, 12],
    [48 + (attack + decay) * 110, 32],
    [118, 70 * sustain],
    [releaseStart, 70 * sustain],
    [releaseEnd, 70],
  ];
  return (
    <svg className="hm14-envelope" viewBox="0 0 180 76" aria-hidden="true">
      <defs>
        <linearGradient id="hm14-envelope-fill" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor="#c48bff" stopOpacity="0.4" />
          <stop offset="100%" stopColor="#c48bff" stopOpacity="0.05" />
        </linearGradient>
      </defs>
      <path d={`M4,70 L${points.map(point => `${point[0]},${point[1]}`).join(' L ')} L176,70 Z`} fill="url(#hm14-envelope-fill)" />
      <path d={`M4,70 L${points.map(point => `${point[0]},${point[1]}`).join(' L ')}`} fill="none" stroke="#cf9cff" strokeWidth="2.5" strokeLinecap="round" />
      {points.map((point, index) => <circle key={index} cx={point[0]} cy={point[1]} r="3" fill="#ddbbff" />)}
    </svg>
  );
}

function WaveStrip({ phase }: { phase: number }) {
  const d = Array.from({ length: 24 }, (_, index) => {
    const x = index * 12;
    const y = 10 + Math.sin((index + phase) / 4) * 4;
    return `${index === 0 ? 'M' : 'L'}${x},${y}`;
  }).join(' ');
  return <svg viewBox="0 0 280 24" preserveAspectRatio="none"><path d={d} fill="none" stroke="#b590ff" strokeWidth="2" strokeLinecap="round" /><path d={`${d} L280,24 L0,24 Z`} fill="url(#hm14-wave-fill)" /><defs><linearGradient id="hm14-wave-fill" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor="#b590ff" stopOpacity="0.24" /><stop offset="100%" stopColor="#b590ff" stopOpacity="0.02" /></linearGradient></defs></svg>;
}
