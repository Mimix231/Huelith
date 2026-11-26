# Huelith Music Studio — Round 21 checkpoint

**Date:** 2026-11-19
**Authoritative baseline:** `Huelith_Dev_Round20_Music_Composer_Resizable_2026-11-19.zip`

## Summary

Round 21 reconstructs the Music Studio work area around actual music composition. It does not replace the Rust/Tauri media renderer or rewrite the verified Web Audio SoundFont engine.

### Four working modes

- **Compose**: Arrangement over an enlarged, resizable Piano Roll. The Mixer is *not* permanently docked in this view. Double-click a MIDI pattern to focus the Piano Roll, or click **Create MIDI pattern** if no pattern exists.
- **Piano Roll**: Full-height MIDI editing with expandable chord/scale/quantize tools, multi-note editing and velocity lanes. Composer tools default to collapsed for more note-editing area.
- **Mixer**: Full-height channel strips, actual audio meters and live level/pan controls. The Mixer may still be floated over Compose when needed.
- **Sound Design**: An actionable workshop for the current instrument, including bank/preset selection, SF2 sample audition, ADSR attack and sustain, filter cutoff, effect-chain overview and the existing detailed Inspector.

Each mode shows a contextual action bar; tabs and panels have subtle navigation animations with **`prefers-reduced-motion: reduce`** support. The header now groups the less-frequently-used MIDI import/export, window controls and layout reset under **Tools**.

### Genuine SoundFont Instrument Browser

New modules: `src/editor/music/instrument-browser.ts`, `src/components/music/InstrumentBrowser.tsx`, and its stylesheet.

- Uses **only presets that exist in imported SoundFont libraries**, never fabricated audio banks or sample files.
- Search by instrument name, bank, program, category and SoundFont filename. General MIDI program-family labels are used as fallbacks where metadata lacks a category.
- Filter by imported bank, category and favorites; favorites persist locally.
- Each preset can be auditioned through the existing SoundFont engine, chosen for the current track, or used after a missing SF2 is relinked.
- Long preset lists use incremental 72-row pagination instead of loading every preset into the DOM simultaneously.
- Escape, modal focus containment and focus return, plus filename tooltips and an explicit missing-bank state.
- Browser-imported SF2 can be selected from **every editing mode**, even when the SoundFonts sidebar tab is closed.

Inactive, formerly decorative sample/loop cards are replaced with clear unavailable-state information. Audio loops and recording remain in a later music round; Huelith does not claim those demo assets are playable.

### Layout and reliability

- Round 20 splitters and all floating-window behaviors are retained. The new layout defaults to more Piano Roll space.
- Per-project hidden panel state and floating geometry now remain isolated while switching between compositions. Saves and exports do not embed these UI preferences in music/audio data.
- One-screen, overflow-contained layout; browser lists, instrument lists, piano keyboard and mixer strips scroll within their respective panels.
- Original Music Studio project save/reopen fix and Video Editor integration remain intact.

## Validation

- `npm run test:round21` runs all music/composer/instrument tests plus the Creative Hub, typography, and cumulative video regression suites.
- `node scripts/validate-source.cjs` validates TypeScript/TSX syntax.
- Focused strict TypeScript checks for the pure music model/instrument search and UI were run with **diagnostic-only ambient dependency declarations** because npm packages are not available offline here.
- Clean recovery patch is checked against the exact Round 20 ZIP; final archive is integrity-checked.

## Windows validation required

The installed-dependency `npm run check`, Windows WebView2 interactions, audio auditioning with a real SF2, and complete Rust/Tauri compilation have **not** been verified in the current container. Windows build and exploratory UI testing are still required.

```powershell
npm ci
.\scripts\verify-round21-windows.ps1
```

Run the manual acceptance checks printed by the script at 1366×768 and 1920×1080, plus 125% display scaling. Verify transitions respect Windows' reduced-motion setting.
