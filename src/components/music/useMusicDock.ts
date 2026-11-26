import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent, type RefObject } from 'react';

export type MusicPanelId = 'browser' | 'inspector' | 'arrange' | 'piano' | 'mixer' | 'design';
export type FloatRect = { left: number; top: number; width: number; height: number; z: number };
export type FloatState = Partial<Record<MusicPanelId, FloatRect>>;
type DragOperation = { id: MusicPanelId; mode: 'move' | 'resize'; startX: number; startY: number; rect: FloatRect };
const cap = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);
const minWidth = 290, minHeight = 190;
const ids: MusicPanelId[] = ['browser', 'inspector', 'arrange', 'piano', 'mixer', 'design'];

export function sanitizeFloatWindows(value: unknown): FloatState {
  if (!value || typeof value !== 'object') return {};
  const input = value as Record<string, any>, output: FloatState = {};
  for (const id of ids) {
    const rect = input[id];
    if (!rect || !['left','top','width','height','z'].every(key => typeof rect[key] === 'number' && Number.isFinite(rect[key]))) continue;
    output[id] = {
      left: cap(rect.left, 0, 10000), top: cap(rect.top, 0, 10000),
      width: cap(rect.width, minWidth, 3000), height: cap(rect.height, minHeight, 2000),
      z: cap(Math.floor(rect.z), 1, 10000),
    };
  }
  return output;
}
function initialFloats(projectId: string): FloatState {
  try { return sanitizeFloatWindows(JSON.parse(localStorage.getItem(`huelith-music-panels:${projectId}`) ?? '{}')); }
  catch { return {}; }
}
export function useMusicDock(projectId: string, workspaceRef: RefObject<HTMLDivElement | null>) {
  // Key persisted geometry by project ID. On switching compositions, never write
  // the *previous* composition's float positions under the new project key.
  const [stored, setStored] = useState<{id:string; floating:FloatState}>(()=>({id:projectId,floating:initialFloats(projectId)}));
  const floating = stored.id === projectId ? stored.floating : initialFloats(projectId);
  const setFloating = useCallback((change: FloatState | ((before: FloatState)=>FloatState)) => {
    setStored(previous => {
      const before = previous.id === projectId ? previous.floating : initialFloats(projectId);
      return {id:projectId,floating:typeof change === 'function' ? change(before) : change};
    });
  },[projectId]);
  const drag = useRef<DragOperation | null>(null);
  const zRef = useRef(50);
  zRef.current = Math.max(zRef.current, ...Object.values(floating).filter(Boolean).map(rect => rect!.z));
  useEffect(() => {
    if (stored.id !== projectId) return;
    try { localStorage.setItem(`huelith-music-panels:${projectId}`, JSON.stringify(stored.floating)); }
    catch { /* Layout remains usable without storage. */ }
  }, [projectId, stored]);
  const bounding = useCallback(() => workspaceRef.current?.getBoundingClientRect(), [workspaceRef]);
  const normalize = useCallback((rect: FloatRect): FloatRect => {
    const root = bounding();
    if (!root) return rect;
    const width = cap(rect.width, minWidth, Math.max(minWidth, root.width - 12));
    const height = cap(rect.height, minHeight, Math.max(minHeight, root.height - 12));
    return { ...rect, width, height, left: cap(rect.left, 0, Math.max(0, root.width - width)), top: cap(rect.top, 0, Math.max(0, root.height - height)) };
  }, [bounding]);
  const bringForward = useCallback((id: MusicPanelId) => setFloating(prev => {
    if (!prev[id]) return prev;
    zRef.current += 1;
    return { ...prev, [id]: { ...prev[id]!, z: zRef.current } };
  }), []);
  const floatPanel = useCallback((id: MusicPanelId, anchor?: HTMLElement) => {
    const root = bounding(); const box = anchor?.getBoundingClientRect();
    zRef.current += 1;
    const next = normalize({
      left: root && box ? box.left - root.left : 70, top: root && box ? box.top - root.top : 95,
      width: box?.width ?? (id === 'browser' || id === 'inspector' ? 335 : 620),
      height: box?.height ?? 420, z: zRef.current,
    });
    setFloating(prev => ({ ...prev, [id]: next }));
    return next;
  }, [bounding, normalize]);
  const dockPanel = useCallback((id: MusicPanelId) => setFloating(prev => {
    if (!prev[id]) return prev;
    const next = { ...prev }; delete next[id]; return next;
  }), []);
  const startPointerDrag = useCallback((id: MusicPanelId, event: PointerEvent<HTMLElement>, mode: 'move' | 'resize', anchor: HTMLElement) => {
    if (event.button !== 0) return;
    event.preventDefault(); event.stopPropagation();
    const current = floating[id] ?? floatPanel(id, anchor);
    zRef.current += 1;
    drag.current = { id, mode, startX: event.clientX, startY: event.clientY, rect: { ...current, z: zRef.current } };
    setFloating(prev => ({ ...prev, [id]: { ...current, z: zRef.current } }));
  }, [floating, floatPanel]);
  useEffect(() => {
    const move = (event: globalThis.PointerEvent) => {
      const current = drag.current;
      if (!current) return;
      const dx = event.clientX - current.startX, dy = event.clientY - current.startY;
      const next = normalize(current.mode === 'move' ? {
        ...current.rect, left: current.rect.left + dx, top: current.rect.top + dy,
      } : { ...current.rect, width: current.rect.width + dx, height: current.rect.height + dy });
      setFloating(prev => ({ ...prev, [current.id]: next }));
    };
    const end = () => { drag.current = null; };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', end); window.addEventListener('pointercancel', end);
    return () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end); };
  }, [normalize]);
  const panelStyle = useCallback((id: MusicPanelId): CSSProperties | undefined => {
    const rect = floating[id]; if (!rect) return;
    return { position: 'absolute', left: rect.left, top: rect.top, width: rect.width, height: rect.height, zIndex: rect.z };
  }, [floating]);
  return { floating, panelStyle, floatPanel, dockPanel, bringForward, startPointerDrag };
}

/** Per-project collapsed sidebars, independent of the project's audio content.
 * Stable IDs avoid writing the previous composition's layout during navigation. */
export function sanitizeHiddenMusicPanels(value: unknown): MusicPanelId[] {
  return Array.isArray(value) ? [...new Set(value.filter((id): id is MusicPanelId => typeof id === 'string' && ids.includes(id as MusicPanelId)))].slice(0, ids.length) : [];
}
function loadHiddenMusicPanels(projectId: string): MusicPanelId[] {
  try { return sanitizeHiddenMusicPanels(JSON.parse(localStorage.getItem(`huelith-music-hidden-panels:${projectId}`) ?? '[]')); }
  catch { return []; }
}
export function useMusicPanelVisibility(projectId: string): [MusicPanelId[], (change: MusicPanelId[] | ((previous: MusicPanelId[]) => MusicPanelId[])) => void] {
  const [stored, setStored] = useState<{ id: string; hidden: MusicPanelId[] }>(() => ({ id: projectId, hidden: loadHiddenMusicPanels(projectId) }));
  const hidden = stored.id === projectId ? stored.hidden : loadHiddenMusicPanels(projectId);
  const setHidden = useCallback((change: MusicPanelId[] | ((previous: MusicPanelId[]) => MusicPanelId[])) => {
    setStored(previous => {
      const current = previous.id === projectId ? previous.hidden : loadHiddenMusicPanels(projectId);
      const next = typeof change === 'function' ? change(current) : change;
      return { id: projectId, hidden: sanitizeHiddenMusicPanels(next) };
    });
  }, [projectId]);
  useEffect(() => {
    if (stored.id !== projectId) return;
    try { localStorage.setItem(`huelith-music-hidden-panels:${projectId}`, JSON.stringify(stored.hidden)); }
    catch { /* panel collapse is still usable without browser storage */ }
  }, [projectId, stored]);
  return [hidden, setHidden];
}
