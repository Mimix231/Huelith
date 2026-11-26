# Huelith Music Studio — Round 17 Checkpoint

2026-11-18 · Built from `Huelith_Dev_Round16_Continued_Mixer_WAV_SoundFonts_2026-11-18.zip`

## Completed

- Music Studio and Video Editor handoff: `Send to Video Editor` renders 48 kHz 16-bit stereo WAV via Round 16's SoundFont/mixer pipeline, opens the video workspace, and adds an audio media asset and clip.
- Video projects may contain an optional `musicSources` list with the editable authored `MusicProject` snapshots. Existing Stage A/B video projects remain valid.
- The Video Editor's Audio inspector displays `Edit in Music Studio` on clips with linked Music Studio source data.
- Sending an edited composition again replaces the existing audio asset (revision increment) instead of adding another clip; ordinary track placement and clip edits remain intact. Source trims are constrained for shortened audio.
- Linked-source metadata is validated on opening projects and removed when its referenced media is deleted.
- Browser-generated WAVs are stored in IndexedDB as `File` objects rather than embedded in project JSON; a separate WAV download is saved for recovery when browser quota is exhausted. Desktop uses an ordinary local `.wav` path selected by the user.
- Removed the fixed 256 MiB SF2 size check from both `soundfonts.ts` and `sf2.ts`. Large desktop banks are not redundantly cached in IndexedDB; browser banks are stored as immutable `File` objects without another full-sized JS array copy during caching.

## Limitations

- The SF2 format uses a 32-bit RIFF length. This change removes Huelith's 256 MiB preflight cap, **not** memory/RIFF/IndexedDB/storage constraints. Extremely large SF2 imports still need 64-bit Windows runtime validation.
- The current Web Audio offline WAV renderer is limited to approximately eight minutes by Round 16's safety budget. Round 17 can link compositions within that existing export capability; long-form chunked WAV streaming is not yet implemented.
- Windows/Tauri/WebView2 compilation and actual hardware SoundFont playback were unavailable in this environment. Compile and test on Windows before release.
- Browser WAV persistence depends on IndexedDB quota; the exported WAV download remains a recoverable external copy.

## Verification

```powershell
npm ci
.\scripts\verify-round17-windows.ps1
```

Expected source checks: `npm run test:round17`, source syntax validation and strict TypeScript check of the pure core model.
