import { useEffect, useMemo, useRef, useState } from 'react';
import { Add, Album, Search, Star, StarBorder, PlayArrow, Piano, Close, CheckCircleOutline } from '@mui/icons-material';
import type { MusicPresetRef, MusicSoundFontLibrary, MusicTrack } from '../../editor/music/project';
import { filterInstruments, flattenImportedInstruments, parseInstrumentFavorites } from '../../editor/music/instrument-browser';
import './InstrumentBrowser.css';

const STORAGE_KEY = 'huelith-music-instrument-favorites-v1';
const PAGE_SIZE = 72;
function loadFavorites(): Set<string> {
  try { return parseInstrumentFavorites(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]')); }
  catch { return new Set(); }
}
type Props = {
  libraries: readonly MusicSoundFontLibrary[];
  loadedIds: readonly string[];
  track: MusicTrack | null;
  importing: boolean;
  onClose: () => void;
  onImport: () => void;
  onRelink: (library: MusicSoundFontLibrary) => void;
  onChoose: (library: MusicSoundFontLibrary, preset: MusicPresetRef) => void;
  onAudition: (library: MusicSoundFontLibrary, preset: MusicPresetRef) => void;
};

export default function InstrumentBrowser({libraries, loadedIds, track, importing, onClose, onImport, onRelink, onChoose, onAudition}: Props) {
  const [query, setQuery] = useState('');
  const [libraryId, setLibraryId] = useState('');
  const [category, setCategory] = useState('All');
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [favorites, setFavorites] = useState<Set<string>>(loadFavorites);
  const [visible, setVisible] = useState(PAGE_SIZE);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const dialogRef = useRef<HTMLElement | null>(null);
  // Capture the trigger before the search field receives autofocus.
  const previousFocus = useRef<HTMLElement | null>(typeof document === 'undefined' ? null : document.activeElement as HTMLElement);
  const loaded = useMemo(() => new Set(loadedIds), [loadedIds]);
  const items = useMemo(() => flattenImportedInstruments(libraries), [libraries]);
  const categories = useMemo(() => ['All', ...new Set(items.filter(item => !libraryId || item.libraryId === libraryId).map(item => item.categoryLabel))].sort((a,b)=> a==='All'?-1:b==='All'?1:a.localeCompare(b)), [items,libraryId]);
  const results = useMemo(() => filterInstruments(items, {query, libraryId, category, favoritesOnly: onlyFavorites, favorites}), [items, query, libraryId, category, onlyFavorites, favorites]);
  useEffect(() => { setVisible(PAGE_SIZE); }, [query, libraryId, category, onlyFavorites]);
  useEffect(() => { if (category !== 'All' && !categories.includes(category)) setCategory('All'); }, [category,categories]);
  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify([...favorites])); }
    catch { /* Favorites remain usable while the app is open. */ }
  },[favorites]);
  useEffect(() => () => previousFocus.current?.focus?.(), []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {event.preventDefault(); onClose();}
      else if (event.key === 'Tab') {
        const focusable = dialogRef.current?.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])');
        if (!focusable?.length) return;
        const first = focusable[0], last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {event.preventDefault();last.focus();}
        else if (!event.shiftKey && document.activeElement === last) {event.preventDefault();first.focus();}
      }
      else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault(); searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  },[onClose]);
  const choosePreset = (bank: MusicSoundFontLibrary, preset: MusicPresetRef) => {
    if (!loaded.has(bank.id)) { onRelink(bank); return; }
    onChoose(bank,preset);
  };
  const toggleFavorite = (key:string) => setFavorites(before => {
    const next = new Set(before);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  return <div className="hm21-instrument-backdrop" onPointerDown={event => { if(event.target===event.currentTarget)onClose(); }}>
    <section ref={dialogRef} className="hm21-instrument-dialog" role="dialog" aria-modal="true" aria-label="SoundFont instrument browser">
      <header className="hm21-instrument-header">
        <div className="hm21-instrument-heading"><Album/><div><h2>Instrument Library</h2><p>Choose and audition real SoundFont presets for {track?.name ?? 'your selected track'}</p></div></div>
        <button type="button" onClick={onClose} aria-label="Close instrument browser"><Close/></button>
      </header>
      <div className="hm21-instrument-main">
        <aside className="hm21-instrument-banks" aria-label="Imported SoundFont banks">
          <strong>Banks <small>{libraries.length}</small></strong>
          <button className={!libraryId?'hm21-bank-choice hm21-bank-current':'hm21-bank-choice'} onClick={()=>setLibraryId('')}><Album fontSize="small"/>All banks <span>{items.length}</span></button>
          {libraries.map(bank=><button key={bank.id} title={bank.name} className={libraryId===bank.id?'hm21-bank-choice hm21-bank-current':'hm21-bank-choice'} onClick={()=>setLibraryId(bank.id)}>
            <Album fontSize="small"/><span className="hm21-bank-label"><strong>{bank.name}</strong><small>{loaded.has(bank.id)?`${bank.presetCount} presets · Ready`:'Missing · Relink SF2'}</small></span>
          </button>)}
          <button className="hm21-import-bank" onClick={onImport} disabled={importing}><Add/>{importing?'Importing…':'Import SoundFont'}</button>
        </aside>
        <div className="hm21-instrument-results">
          <div className="hm21-instrument-filters">
            <label className="hm21-instrument-search"><Search/><input ref={searchRef} autoFocus value={query} onChange={event=>setQuery(event.target.value)} placeholder="Search by name, category or program…" aria-label="Search imported instruments"/></label>
            <select aria-label="Instrument category" value={category} onChange={event=>setCategory(event.target.value)}>{categories.map(value=><option key={value} value={value}>{value}</option>)}</select>
            <button className={onlyFavorites?'hm21-favorites-active':''} aria-pressed={onlyFavorites} onClick={()=>setOnlyFavorites(value=>!value)}><Star fontSize="small"/>Favorites</button>
          </div>
          <div className="hm21-instrument-summary"><span>{results.length} matching preset{results.length===1?'':'s'}</span><span>{track?.presetName ?? 'Choose a preset to begin'}</span></div>
          <div className="hm21-instrument-list" role="list" aria-label="Available instrument presets">
            {results.slice(0,visible).map(preset=>{
              const bank=libraries.find(item=>item.id===preset.libraryId)!;
              const available=loaded.has(bank.id);
              const active=track?.soundfont===bank.id&&track.bank===preset.bank&&track.preset===preset.preset;
              return <div role="listitem" className={active?'hm21-preset-row hm21-preset-current':'hm21-preset-row'} key={preset.key}>
                <button className="hm21-preset-select" onClick={()=>choosePreset(bank,preset)} title={available?`Select ${preset.name}`:`Relink ${bank.name}`}>
                  <Piano fontSize="small"/><span className="hm21-preset-text"><strong>{preset.name}</strong><small>{preset.categoryLabel} · {bank.name} · Bank {preset.bank} / Program {preset.preset}</small></span>{active&&<CheckCircleOutline className="hm21-selected-check" fontSize="small"/>}
                </button>
                <button title={available?`Audition ${preset.name}`:'Relink SoundFont first'} aria-label={`Audition ${preset.name}`} disabled={!available} onClick={()=>onAudition(bank,preset)}><PlayArrow/></button>
                <button title={favorites.has(preset.key)?'Remove favorite':'Add favorite'} aria-label={`${favorites.has(preset.key)?'Unfavorite':'Favorite'} ${preset.name}`} aria-pressed={favorites.has(preset.key)} onClick={()=>toggleFavorite(preset.key)}>{favorites.has(preset.key)?<Star className="hm21-starred"/>:<StarBorder/>}</button>
              </div>;
            })}
            {!results.length&&<div className="hm21-empty-presets"><Piano/><strong>{items.length?'No matching instruments':'No SoundFonts imported yet'}</strong><p>{items.length?'Try another name, category, or turn off Favorites.':'Import an SF2 file to see its real instrument presets.'}</p><button onClick={onImport} disabled={importing}>Import .sf2</button></div>}
            {results.length>visible&&<button className="hm21-instrument-more" onClick={()=>setVisible(before=>before+PAGE_SIZE)}>Show more ({results.length-visible} remaining)</button>}
          </div>
        </div>
      </div>
      <footer className="hm21-instrument-footer"><span>All presets remain editable MIDI. Audition uses the selected SoundFont's actual samples.</span><button onClick={onClose}>Done</button></footer>
    </section>
  </div>;
}
