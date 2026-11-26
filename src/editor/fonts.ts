/** Native installed fonts are loaded as exact faces, not merely listed by name.
 * Browser/Canvas and WebGPU text overlays share the same registered FontFace.
 * Round 12 will extend this registry with color-emoji shaping/rasterization.
 */
export const FALLBACK_FONTS = [
  'Arial', 'Calibri', 'Cambria', 'Consolas', 'Courier New', 'Georgia',
  'Impact', 'Segoe UI', 'Tahoma', 'Times New Roman', 'Trebuchet MS', 'Verdana',
];

export interface FontCatalog {
  families: string[];
  source: 'system' | 'fallback';
}

export const FONT_READY_EVENT = 'huelith-fonts-updated';
let pending: Promise<FontCatalog> | undefined;
const installedFaces = new Map<string, string>();
const faceRequests = new Map<string, Promise<boolean>>();
const failedFaces = new Map<string, string>();

export function normalizeFontFamilies(families: string[]): string[] {
  const sorted = new Map<string, string>();
  for (const raw of families) {
    const name = raw.trim();
    if (name && !sorted.has(name.toLocaleLowerCase())) sorted.set(name.toLocaleLowerCase(), name);
  }
  return [...sorted.values()].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
}

async function discover(): Promise<FontCatalog> {
  if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const families = await invoke<string[]>('list_system_fonts');
      if (families.length) return { families: normalizeFontFamilies(families), source: 'system' };
    } catch (error) {
      console.warn('Installed font discovery failed:', error);
    }
  }
  return { families: normalizeFontFamilies(FALLBACK_FONTS), source: 'fallback' };
}

export function systemFonts(refresh = false): Promise<FontCatalog> {
  if (refresh) {
    pending = undefined;
    faceRequests.clear();
    failedFaces.clear();
    if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
      pending = import('@tauri-apps/api/core').then(({invoke}) => invoke<string[]>('refresh_system_fonts'))
        .then(families => ({families:normalizeFontFamilies(families),source:'system' as const}))
        .catch(() => discover());
    }
  }
  pending ??= discover();
  return pending;
}

function baseFamily(value: string): string {
  return value.split(',')[0].trim().replace(/^["']|["']$/g, '');
}

function fontKey(name: string): string {
  return baseFamily(name).toLocaleLowerCase();
}

/** Never let CSS injection or a comma in a family string create invalid CSS. */
function quoteFamily(value: string): string {
  return `"${value.replace(/[\\"\r\n;]/g, '')}"`;
}

/** This alias is registered only after the *actual installed bytes* are loaded. */
export function fontCssFamily(name: string): string {
  const first = baseFamily(name);
  const alias = installedFaces.get(fontKey(first));
  const names = name.split(',').map(part => baseFamily(part)).filter(Boolean);
  // The fallback chain is kept for ordinary built-in CSS font stacks.
  return [...(alias ? [quoteFamily(alias)] : []), ...names.map(quoteFamily), 'sans-serif'].join(', ');
}

/** Explicit system colour-glyph fallbacks for text containing emojis.
 * Normal text keeps its exact existing font stack and pixel-font fidelity.
 */
export function fontEmojiCssFamily(name: string): string {
  const exact = fontCssFamily(name);
  return exact.replace(/, sans-serif$/, ', "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", sans-serif');
}

export function fontLoadError(family: string, weight = 400, italic = false): string | undefined {
  return failedFaces.get(`${fontKey(family)}:${weight}:${italic}`);
}

/** Normalize both browser binary values and Tauri's JSON Vec<u8> values.
 * A rejected malformed response must never be passed into FontFace.
 */
export function normalizeNativeFontBytes(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (Array.isArray(value) && value.length > 0 && value.length <= 48 * 1024 * 1024 &&
      value.every(byte => Number.isInteger(byte) && byte >= 0 && byte <= 255)) {
    return Uint8Array.from(value as number[]);
  }
  return null;
}

/** Load the exact native face into WebView2. Font bytes stay in memory and
 * aren't written to the project, bundled or exposed as a local filesystem path.
 * Calling this repeatedly is cheap: faces and concurrent requests are cached.
 */
export function ensureSystemFont(family: string, weight = 400, italic = false): Promise<boolean> {
  const name = baseFamily(family);
  if (!name || typeof document === 'undefined' || typeof window === 'undefined') return Promise.resolve(false);
  if (!('__TAURI_INTERNALS__' in window)) return Promise.resolve(true); // Regular browser uses local CSS fonts.
  const numericWeight = Math.max(100, Math.min(900, Math.round(weight / 100) * 100));
  const key = `${fontKey(name)}:${numericWeight}:${italic}`;
  const existing = faceRequests.get(key);
  if (existing) return existing;
  const request = (async (): Promise<boolean> => {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      // Tauri's IPC serializes Rust Vec<u8> as a JavaScript number array,
      // not necessarily an ArrayBuffer. Treat the IPC result as untrusted data
      // and normalize all supported byte representations before FontFace.load.
      const value: unknown = await invoke<unknown>('load_system_font', { family: name, weight: numericWeight, italic });
      const bytes = normalizeNativeFontBytes(value);
      if (!bytes || !bytes.byteLength) throw Error(`Installed font '${name}' returned no font data`);
      const alias = `HuelithFont_${Array.from(new TextEncoder().encode(fontKey(name)))
        .map(byte => byte.toString(16).padStart(2, '0')).join('')}`;
      // DOM FontFace requires an ArrayBuffer, not a view whose backing store may be SharedArrayBuffer.
      const fontBuffer = new ArrayBuffer(bytes.byteLength);
      new Uint8Array(fontBuffer).set(bytes);
      const face = new FontFace(alias, fontBuffer, { weight: String(numericWeight), style: italic ? 'italic' : 'normal' });
      await face.load();
      document.fonts.add(face);
      installedFaces.set(fontKey(name), alias);
      failedFaces.delete(key);
      window.dispatchEvent(new Event(FONT_READY_EVENT));
      return true;
    } catch (error) {
      failedFaces.set(key, error instanceof Error ? error.message : String(error));
      // Preserve the failure until refresh, avoiding repeated native IPC on every redraw.
      window.dispatchEvent(new Event(FONT_READY_EVENT));
      return false;
    }
  })();
  faceRequests.set(key, request);
  return request;
}

export function ensureFontStyle(family: string, weight: string | number, italic: boolean): Promise<boolean> {
  const normalized = Number(weight);
  return ensureSystemFont(family, Number.isFinite(normalized) ? normalized : 400, italic);
}
