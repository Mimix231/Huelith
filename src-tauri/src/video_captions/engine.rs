use std::{
    collections::{hash_map::DefaultHasher, VecDeque},
    fs::{self, File},
    hash::Hasher,
    io::{BufReader, BufWriter, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};

use super::{parse_transcript, CaptionCue};

const RATE: u64 = 16_000;
const WAV_HEADER: u64 = 44;
const SCAN_SAMPLES: usize = 1600;
const QUIET_GAP: u64 = RATE * 6;
const HANDLE: u64 = RATE / 2;
const BATCH_LIMIT: usize = 24;
// A cold CUDA kernel can outweigh the savings on a short selection.
const GPU_MIN_SECONDS: f64 = 30.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Span {
    first: u64,
    end: u64,
}

impl Span {
    fn seconds(self) -> f64 {
        (self.end - self.first) as f64 / RATE as f64
    }
    fn offset(self) -> f64 {
        self.first as f64 / RATE as f64
    }
}

#[derive(Default)]
pub(super) struct CaptionCache {
    requests: VecDeque<(String, Vec<CaptionCue>)>,
    chunks: VecDeque<((u64, String), Vec<CaptionCue>)>,
}

impl CaptionCache {
    pub(super) fn prior_request(&mut self, key: &str) -> Option<Vec<CaptionCue>> {
        let index = self.requests.iter().position(|entry| entry.0 == key)?;
        let entry = self.requests.remove(index)?;
        let cues = entry.1.clone();
        self.requests.push_back(entry);
        Some(cues)
    }
    pub(super) fn remember_request(&mut self, key: String, cues: Vec<CaptionCue>) {
        self.requests.push_back((key, cues));
        if self.requests.len() > 4 {
            self.requests.pop_front();
        }
    }
    fn prior_chunk(&mut self, key: &(u64, String)) -> Option<Vec<CaptionCue>> {
        let index = self.chunks.iter().position(|entry| &entry.0 == key)?;
        let entry = self.chunks.remove(index)?;
        let cues = entry.1.clone();
        self.chunks.push_back(entry);
        Some(cues)
    }
    fn remember_chunk(&mut self, key: (u64, String), cues: Vec<CaptionCue>) {
        self.chunks.push_back((key, cues));
        while self.chunks.len() > 48
            || self.chunks.iter().map(|entry| entry.1.len()).sum::<usize>() > 8192
        {
            self.chunks.pop_front();
        }
    }
}

pub(super) fn check_cancelled(cancelled: &AtomicBool) -> Result<(), String> {
    if cancelled.load(Ordering::Relaxed) {
        Err("Caption creation cancelled".into())
    } else {
        Ok(())
    }
}

fn io_error(error: std::io::Error) -> String {
    error.to_string()
}

/// Keep the half-second before and after each active range. Only long stretches
/// of near-silence split a region, so words and neighboring context stay together.
fn speech_spans(wav: &Path, frames: u64, cancelled: &AtomicBool) -> Result<Vec<Span>, String> {
    let mut reader = BufReader::new(File::open(wav).map_err(io_error)?);
    reader.seek(SeekFrom::Start(WAV_HEADER)).map_err(io_error)?;
    let mut block = [0u8; SCAN_SAMPLES * 2];
    let mut first_audible = None;
    let mut last_audible = 0u64;
    let mut at = 0u64;
    let mut spans = Vec::new();
    while at < frames {
        check_cancelled(cancelled)?;
        let count = (frames - at).min(SCAN_SAMPLES as u64);
        let bytes = &mut block[..count as usize * 2];
        reader.read_exact(bytes).map_err(io_error)?;
        let audible = bytes
            .chunks_exact(2)
            .any(|pair| i16::from_le_bytes([pair[0], pair[1]]).unsigned_abs() >= 8);
        if audible {
            first_audible.get_or_insert(at);
            last_audible = at + count;
        } else if at - last_audible >= QUIET_GAP {
            if let Some(first) = first_audible.take() {
                spans.push(Span {
                    first: first.saturating_sub(HANDLE),
                    end: last_audible + HANDLE,
                });
            }
        }
        at += count;
    }
    if let Some(first) = first_audible {
        spans.push(Span {
            first: first.saturating_sub(HANDLE),
            end: frames.min(last_audible + HANDLE),
        });
    }
    Ok(spans)
}

fn wav_header(data: u32) -> [u8; 44] {
    let mut header = *b"RIFF\0\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x80\x3e\0\0\0\x7d\0\0\x02\0\x10\0data\0\0\0\0";
    header[4..8].copy_from_slice(&(36 + data).to_le_bytes());
    header[40..44].copy_from_slice(&data.to_le_bytes());
    header
}

fn pcm_chunk(
    reader: &mut BufReader<File>,
    span: Span,
    output: Option<&Path>,
    cancelled: &AtomicBool,
) -> Result<u64, String> {
    reader
        .seek(SeekFrom::Start(WAV_HEADER + span.first * 2))
        .map_err(io_error)?;
    let bytes = (span.end - span.first) * 2;
    let mut writer = output
        .map(File::create)
        .transpose()
        .map_err(io_error)?
        .map(BufWriter::new);
    if let Some(writer) = &mut writer {
        writer
            .write_all(&wav_header(bytes as u32))
            .map_err(io_error)?;
    }
    let mut buffer = [0u8; 65536];
    let mut remaining = bytes;
    let mut hash = DefaultHasher::new();
    while remaining > 0 {
        check_cancelled(cancelled)?;
        let part = remaining.min(buffer.len() as u64);
        let block = &mut buffer[..part as usize];
        reader.read_exact(block).map_err(io_error)?;
        hash.write(block);
        if let Some(writer) = &mut writer {
            writer.write_all(block).map_err(io_error)?;
        }
        remaining -= part;
    }
    if let Some(writer) = &mut writer {
        writer.flush().map_err(io_error)?;
    }
    Ok(hash.finish())
}

struct Chunk {
    span: Span,
    input: PathBuf,
    output: PathBuf,
    key: (u64, String),
}

fn progress_number(log: &Path) -> u32 {
    let Ok(mut file) = File::open(log) else {
        return 0;
    };
    let length = file.metadata().map_or(0, |info| info.len());
    let _ = file.seek(SeekFrom::Start(length.saturating_sub(4096)));
    let mut tail = Vec::new();
    let _ = file.read_to_end(&mut tail);
    String::from_utf8_lossy(&tail)
        .lines()
        .rev()
        .take_while(|line| !line.starts_with("main: processing"))
        .find_map(|line| {
            let value = line.split_once("progress =")?.1.trim().strip_suffix('%')?;
            value.parse::<u32>().ok()
        })
        .unwrap_or(0)
}

fn last_log_lines(log: &Path) -> String {
    let Ok(mut file) = File::open(log) else {
        return String::new();
    };
    let length = file.metadata().map_or(0, |info| info.len());
    let _ = file.seek(SeekFrom::Start(length.saturating_sub(2048)));
    let mut tail = Vec::new();
    let _ = file.read_to_end(&mut tail);
    String::from_utf8_lossy(&tail).trim().to_owned()
}

fn using_cuda(log: &Path) -> bool {
    let Ok(file) = File::open(log) else {
        return false;
    };
    let mut header = Vec::new();
    let _ = file.take(16_384).read_to_end(&mut header);
    String::from_utf8_lossy(&header).contains("whisper_backend_init_gpu: using CUDA")
}

fn run_batch(
    executable: &Path,
    model: &Path,
    language: &str,
    gpu: bool,
    chunks: &[Chunk],
    log: &Path,
    cancelled: &AtomicBool,
    progress: impl Fn(usize, u32, bool),
) -> Result<(), String> {
    check_cancelled(cancelled)?;
    let threads = std::thread::available_parallelism()
        .map_or(4, |count| count.get().saturating_sub(2).clamp(2, 8));
    let mut command = Command::new(executable);
    command
        .current_dir(
            executable
                .parent()
                .ok_or("Speech engine folder unavailable")?,
        )
        .args([
            "-sns",
            "-ojf",
            "-ml",
            "64",
            "-sow",
            "-pp",
            "-t",
            &threads.to_string(),
            "-l",
            language,
            "--prompt",
            "Huelith, video editing, effects.",
        ])
        .arg("-m")
        .arg(model)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(File::create(log).map_err(io_error)?);
    if !gpu {
        command.arg("-ng");
    }
    for chunk in chunks {
        command
            .arg("-f")
            .arg(&chunk.input)
            .arg("-of")
            .arg(&chunk.output);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command.spawn().map_err(io_error)?;
    let mut last = (usize::MAX, u32::MAX, false);
    let mut gpu_active = false;
    loop {
        if check_cancelled(cancelled).is_err() {
            let _ = child.kill();
            let _ = child.wait();
            return check_cancelled(cancelled);
        }
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return Ok(()),
            Ok(Some(status)) => {
                return Err(format!(
                    "Speech recognition exited with {status}. {}",
                    last_log_lines(log)
                ))
            }
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(error.to_string());
            }
            Ok(None) => {}
        }
        let ready = chunks
            .iter()
            .take_while(|chunk| chunk.output.with_extension("json").is_file())
            .count();
        gpu_active |= gpu && using_cuda(log);
        let next = (ready, progress_number(log), gpu_active);
        if next != last {
            progress(next.0, next.1, next.2);
            last = next;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

pub(super) struct Engine<'a> {
    pub cpu: &'a Path,
    pub gpu: Option<&'a Path>,
    pub model: &'a Path,
    pub gpu_failed: &'a AtomicBool,
    pub cache: &'a std::sync::Mutex<CaptionCache>,
}

impl Engine<'_> {
    pub(super) fn transcribe(
        &self,
        wav: &Path,
        language: &str,
        cancelled: &AtomicBool,
        notify: impl Fn(String),
    ) -> Result<Vec<CaptionCue>, String> {
        let frames = fs::metadata(wav)
            .map_err(io_error)?
            .len()
            .checked_sub(WAV_HEADER)
            .ok_or("Invalid caption audio")?
            / 2;
        notify("Finding speech ranges in the audio…".into());
        let spans = speech_spans(wav, frames, cancelled)?;
        let folder = wav.parent().ok_or("Caption working folder missing")?;
        let mut reader = BufReader::new(File::open(wav).map_err(io_error)?);
        let mut result = Vec::new();
        let mut fresh = Vec::new();
        let mut reused = 0;
        let model = fs::metadata(self.model).map_err(io_error)?;
        let tag = format!(
            "{language}:{:?}:{}:{}",
            model.modified(),
            model.len(),
            self.gpu.is_some()
        );
        for (index, span) in spans.into_iter().enumerate() {
            let complete = span.first == 0 && span.end == frames;
            let input = if complete {
                wav.to_owned()
            } else {
                folder.join(format!("speech-{index}.wav"))
            };
            let hash = pcm_chunk(
                &mut reader,
                span,
                (!complete).then_some(input.as_path()),
                cancelled,
            )?;
            let key = (hash, tag.clone());
            let prior = self
                .cache
                .lock()
                .map_err(|_| "Caption cache unavailable")?
                .prior_chunk(&key);
            if let Some(cues) = prior {
                reused += 1;
                extend_at(&mut result, cues, span.offset());
            } else {
                fresh.push(Chunk {
                    span,
                    input,
                    output: folder.join(format!("speech-{index}")),
                    key,
                });
            }
        }
        let needed = fresh.len();
        let prefer_gpu =
            fresh.iter().map(|chunk| chunk.span.seconds()).sum::<f64>() >= GPU_MIN_SECONDS;
        if reused > 0 {
            notify(format!(
                "Reused {reused} recognized {}",
                if reused == 1 { "range" } else { "ranges" }
            ));
        }
        for (group, batch) in fresh.chunks(BATCH_LIMIT).enumerate() {
            let gpu = self
                .gpu
                .filter(|_| prefer_gpu && !self.gpu_failed.load(Ordering::Relaxed));
            let log = folder.join("whisper.log");
            let start = group * BATCH_LIMIT;
            let describe = |done: usize, percent: u32, gpu: bool| {
                let global = start + done;
                let progress = (global * 100 + percent as usize).min(needed * 100) / needed.max(1);
                let backend = if gpu { "GPU" } else { "CPU" };
                notify(format!(
                    "Recognizing speech · {backend} · {progress}% ({global}/{needed} ranges)"
                ));
            };
            notify("Starting speech recognition…".into());
            let attempt = run_batch(
                gpu.unwrap_or(self.cpu),
                self.model,
                language,
                gpu.is_some(),
                batch,
                &log,
                cancelled,
                describe,
            );
            if let Err(problem) = attempt {
                check_cancelled(cancelled)?;
                if gpu.is_none() {
                    return Err(problem);
                }
                self.gpu_failed.store(true, Ordering::Relaxed);
                for chunk in batch {
                    let _ = fs::remove_file(chunk.output.with_extension("json"));
                }
                notify("Graphics acceleration unavailable. Continuing on CPU…".into());
                run_batch(
                    self.cpu, self.model, language, false, batch, &log, cancelled, describe,
                )?;
            } else if gpu.is_some() && !using_cuda(&log) {
                self.gpu_failed.store(true, Ordering::Relaxed);
            }
            describe(
                batch.len(),
                0,
                gpu.is_some() && !self.gpu_failed.load(Ordering::Relaxed),
            );
            for chunk in batch {
                check_cancelled(cancelled)?;
                let json =
                    fs::read_to_string(chunk.output.with_extension("json")).map_err(io_error)?;
                let cues = parse_transcript(&json, chunk.span.seconds(), "speech")?;
                self.cache
                    .lock()
                    .map_err(|_| "Caption cache unavailable")?
                    .remember_chunk(chunk.key.clone(), cues.clone());
                extend_at(&mut result, cues, chunk.span.offset());
            }
        }
        result.sort_by(|a, b| a.start.total_cmp(&b.start));
        if result.len() > 4096 {
            return Err(
                "Speech generated too many captions. Choose a shorter range or a dialogue track."
                    .into(),
            );
        }
        Ok(result)
    }
}

fn extend_at(target: &mut Vec<CaptionCue>, cues: Vec<CaptionCue>, offset: f64) {
    target.extend(cues.into_iter().map(|mut cue| {
        cue.start += offset;
        cue.end += offset;
        cue
    }));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "requires optional CUDA speech runtime and HUELITH_CAPTION_BENCH_WAV"]
    fn long_narration_uses_cuda_and_caches_recognized_ranges() {
        let sample = PathBuf::from(
            std::env::var_os("HUELITH_CAPTION_BENCH_WAV")
                .expect("Choose a 16 kHz mono narration sample longer than 30 seconds"),
        );
        let folder =
            std::env::temp_dir().join(format!("huelith-cuda-caption-test-{}", std::process::id()));
        fs::create_dir_all(&folder).unwrap();
        let _cleanup = super::super::WorkFiles(folder.clone());
        let wav = folder.join("mix.wav");
        fs::copy(sample, &wav).unwrap();
        let resources = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/speech");
        let cpu = resources.join("Release/whisper-cli.exe");
        let gpu = resources.join("Release/cuda/whisper-cli.exe");
        let model = resources.join("ggml-base-q5_1.bin");
        let cache = std::sync::Mutex::new(CaptionCache::default());
        let running = AtomicBool::new(false);
        let engine = Engine {
            cpu: &cpu,
            gpu: Some(&gpu),
            model: &model,
            gpu_failed: &running,
            cache: &cache,
        };
        let cancelled = AtomicBool::new(false);
        let started = std::time::Instant::now();
        let cues = engine
            .transcribe(&wav, "en", &cancelled, |message| println!("{message}"))
            .unwrap();
        let cold = started.elapsed();
        assert!(
            using_cuda(&folder.join("whisper.log")),
            "CUDA backend was unavailable"
        );
        assert!(!cues.is_empty());
        assert!(cues.iter().all(|cue| cue
            .words
            .iter()
            .all(|word| word.start >= 0.0 && word.end <= cue.end - cue.start + 1e-8)));
        let started = std::time::Instant::now();
        let reused = engine
            .transcribe(&wav, "en", &cancelled, |message| println!("{message}"))
            .unwrap();
        assert_eq!(
            serde_json::to_value(&cues).unwrap(),
            serde_json::to_value(&reused).unwrap()
        );
        println!(
            "{} CUDA caption cues in {} ms, cache replay in {} ms",
            cues.len(),
            cold.as_millis(),
            started.elapsed().as_millis()
        );
    }

    #[test]
    fn quiet_regions_preserve_acoustic_padding_and_caption_offsets() {
        let folder =
            std::env::temp_dir().join(format!("huelith-speech-ranges-{}", std::process::id()));
        fs::create_dir_all(&folder).unwrap();
        let _cleanup = super::super::WorkFiles(folder.clone());
        let wav = folder.join("mix.wav");
        let mut samples = vec![0i16; (RATE * 12) as usize];
        samples[RATE as usize..(RATE * 2) as usize].fill(9);
        samples[(RATE * 9) as usize..(RATE * 10) as usize].fill(-9);
        let mut file = BufWriter::new(File::create(&wav).unwrap());
        file.write_all(&wav_header((samples.len() * 2) as u32))
            .unwrap();
        for sample in &samples {
            file.write_all(&sample.to_le_bytes()).unwrap();
        }
        file.flush().unwrap();
        let spans = speech_spans(&wav, samples.len() as u64, &AtomicBool::new(false)).unwrap();
        assert_eq!(
            spans,
            [
                Span {
                    first: RATE / 2,
                    end: RATE * 2 + HANDLE
                },
                Span {
                    first: RATE * 9 - HANDLE,
                    end: RATE * 10 + HANDLE
                }
            ]
        );
        let json = r#"{"transcription":[{"text":"One word","offsets":{"from":500,"to":1500},"tokens":[{"text":" One","offsets":{"from":600,"to":900}}]}]}"#;
        let mut result = Vec::new();
        extend_at(
            &mut result,
            parse_transcript(json, spans[1].seconds(), "test").unwrap(),
            spans[1].offset(),
        );
        assert_eq!((result[0].start, result[0].end), (9., 10.));
        assert!((result[0].words[0].start - 0.1).abs() < 1e-9);
    }
}
