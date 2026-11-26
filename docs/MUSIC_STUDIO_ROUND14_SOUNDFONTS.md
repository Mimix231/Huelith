# Huelith Music Studio — Round 14 SoundFont playback

## Play an SF2 instrument

1. Open **Music Studio** and choose **SoundFonts** in the left browser.
2. Click **Import .SF2** and select an uncompressed SoundFont 2 bank from your own collection.
3. The library panel now displays the actual presets parsed from that file. Select a preset to assign it to the selected MIDI track and hear a preview note.
4. Create or select a MIDI pattern, add notes in the piano roll, and press **Play**.
5. Save your `.huelith` music project normally. Imported SF2 source references and preset assignments are included. Huelith does **not** embed the entire SF2 bank in the project.
6. On reopening, Huelith restores cached browser imports or reads the desktop SF2 path. If a file was moved or browser cache is unavailable, select its track and use **Relink missing .sf2 bank**.

## What is supported

- Standard uncompressed `.sf2` RIFF SoundFonts, with real 16-bit PCM playback.
- Preset / instrument / key zone / velocity zone selection.
- Global and local generator ranges, tuning, initial attenuation, basic amplitude envelopes, low-pass filters, panning, sample loops, stereo sample links, and exclusive groups.
- Sample-accurate scheduling through the Web Audio clock, looping, seeking, pause/stop, and muted/soloed tracks.
- SoundFont preset discovery, audition, multiple imported banks, and reload/relink.
- Responsive playback with bounded PCM buffer caching and a voice limit.

## Known limitations

- This is an initial SF2 sampler, **not** a complete SoundFont 2.04 synthesizer. It does not yet reproduce all modulators, controllers, per-instrument effects/sends, stereo placement edge cases, or loop-until-note-release tail behavior.
- `.sfz` text instrument definitions and compressed `.sf3` files are not supported.
- Mixer effects, effect sends and buses remain UI/project metadata for Round 16; they do not yet process the audio output.
- MIDI import/export and complete note editing remain Round 15; offline audio export is planned for Round 16.
- The catalog labels for common GM banks are examples, not bundled SoundFont files. Import your own properly licensed `.sf2` bank.
- Offline rendering, Windows WebView2 audio latency, and the exact appearance of the user-provided interface concept have not been verified end-to-end here.

## Validation

From the project directory:

```powershell
npm ci
npm run check
npm run test:round14
npm run test:round13
```

The SF2 suite includes a generated synthetic bank and can also test a real `TimGM6mb.sf2` file on systems where it is already installed. The source archive **does not** include that SoundFont file.
