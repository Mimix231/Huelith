//! Offline speech recognition using the authored mix and pinned whisper.cpp.
mod engine;
use std::{collections::{HashMap,HashSet},path::{Path,PathBuf},sync::{Arc,Mutex,atomic::{AtomicBool,Ordering}}};
use serde::Serialize;
use tauri::{Emitter,Manager};
use crate::media::{self,AudioSource};
use engine::{CaptionCache,Engine,check_cancelled};

#[derive(Default)]
pub struct CaptionJobs {
    running: Mutex<HashMap<String,Arc<AtomicBool>>>,
    cache: Arc<Mutex<CaptionCache>>,
    gpu_failed: Arc<AtomicBool>,
}
#[derive(Clone,Serialize)]#[serde(rename_all="camelCase")]struct Progress{job_id:String,stage:String}
#[derive(Clone,Debug,Serialize)]pub struct CaptionWord{pub text:String,pub start:f64,pub end:f64}
#[derive(Clone,Debug,Serialize)]#[serde(rename_all="camelCase")]
pub struct CaptionCue{pub id:String,pub start:f64,pub end:f64,pub text:String,pub words:Vec<CaptionWord>,pub needs_review:bool}
struct WorkFiles(PathBuf);
impl Drop for WorkFiles {
    fn drop(&mut self) {
        if let Ok(entries)=std::fs::read_dir(&self.0) {
            for entry in entries.flatten(){let _=std::fs::remove_file(entry.path());}
        }
        let _=std::fs::remove_dir(&self.0);
    }
}
fn parse_transcript(json:&str,duration:f64,job_id:&str)->Result<Vec<CaptionCue>,String>{
    let value:serde_json::Value=serde_json::from_str(json).map_err(|e|format!("Speech output is invalid: {e}"))?;
    let segments=value["transcription"].as_array().ok_or("Speech output contains no transcript")?;let mut cues:Vec<CaptionCue>=Vec::new();
    for (index,segment) in segments.iter().enumerate(){
        let text=segment["text"].as_str().unwrap_or("").trim().to_string();
        let start=(segment["offsets"]["from"].as_f64().unwrap_or(0.)/1000.).clamp(0.,duration);
        let end=(segment["offsets"]["to"].as_f64().unwrap_or(0.)/1000.).clamp(0.,duration);
        if text.is_empty()||end<=start||text.starts_with("[_"){continue;}
        let mut words:Vec<CaptionWord>=Vec::new();
        let mut needs_review=false;
        if let Some(tokens)=segment["tokens"].as_array(){for token in tokens{
            let raw=token["text"].as_str().unwrap_or("");if raw.trim().is_empty()||raw.trim().starts_with('['){continue;}
            if raw.chars().any(char::is_alphabetic)&&token["p"].as_f64().is_some_and(|p|p<0.45){needs_review=true;}
            let from=(token["offsets"]["from"].as_f64().unwrap_or(start*1000.)/1000.-start).clamp(0.,end-start);
            let to=(token["offsets"]["to"].as_f64().unwrap_or((start+from)*1000.)/1000.-start).clamp(from,end-start);
            if !raw.starts_with(char::is_whitespace)&&!words.is_empty(){let last=words.last_mut().unwrap();last.text.push_str(raw);last.end=to.max(last.end);}
            else{words.push(CaptionWord{text:raw.trim().to_string(),start:from,end:to});}
        }}
        for i in 0..words.len(){if words[i].end<=words[i].start{words[i].end=words.get(i+1).map(|w|w.start).unwrap_or(end-start).max(words[i].start);}}
        // Whisper can leave the final word in a sub-frame cue when it splits a
        // line at the character limit. Keep it visible in the preceding cue.
        let tail=cues.last_mut().filter(|previous|end-start<0.25&&(start-previous.end).abs()<0.12
            &&end-previous.start<=6.5&&previous.text.chars().count()+1+text.chars().count()<=84);
        if let Some(previous)=tail{
            let offset=start-previous.start;
            previous.text.push(' ');previous.text.push_str(&text);
            previous.end=previous.end.max(end);
            previous.needs_review|=needs_review;
            previous.words.extend(words.into_iter().map(|mut word|{word.start+=offset;word.end+=offset;word}));
        }else{
            cues.push(CaptionCue{id:format!("{job_id}:{index}"),start,end,text,words,needs_review});
        }
    }
    if cues.len()>4096{return Err("Speech generated too many captions for one project".into());}
    Ok(cues)
}
fn plan_key(audio:&[AudioSource],duration:f64,language:&str,model:&Path,prefer_gpu:bool)->Option<String>{
    use std::fmt::Write;
    let model=std::fs::metadata(model).ok()?;
    let mut key=format!("{language}:{duration}:{prefer_gpu}:{:?}:{}:{audio:?}",model.modified().ok()?,model.len());
    let mut paths=HashSet::new();
    for source in audio.iter().filter(|clip|paths.insert(&clip.path)){
        let info=std::fs::metadata(&source.path).ok()?;
        write!(&mut key,":{}:{:?}",info.len(),info.modified().ok()?).ok()?;
    }
    Some(key)
}

struct Recognition<'a>{
    job:&'a str,audio:&'a [AudioSource],duration:f64,language:&'a str,
    prefer_gpu:bool,cancelled:&'a AtomicBool,cache:&'a Mutex<CaptionCache>,gpu_failed:&'a AtomicBool,
}

fn recognize(app:&tauri::AppHandle,request:Recognition<'_>)->Result<Vec<CaptionCue>,String>{
    let Recognition{job,audio,duration,language,prefer_gpu,cancelled,cache,gpu_failed}=request;
    let root=if cfg!(debug_assertions){Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/speech")}else{app.path().resource_dir().map_err(|e|e.to_string())?.join("speech")};
    let binary_dir=if cfg!(debug_assertions){root.join("Release")}else{root.join("engine")};
    let mut executable=binary_dir.join("whisper-cli.exe");
    if !executable.is_file(){executable=root.join("whisper-cli.exe");}
    let cuda=binary_dir.join("cuda");
    let gpu=(prefer_gpu&&cuda.join("ggml-cuda.dll").is_file()&&cuda.join("cublas64_11.dll").is_file())
        .then(||cuda.join("whisper-cli.exe")).filter(|path|path.is_file());
    let model=root.join("ggml-base-q5_1.bin");
    if !executable.is_file()||!model.is_file(){return Err("Bundled offline speech engine is missing. Reinstall Huelith or run scripts/prepare-video-speech.ps1 when building from source.".into());}
    check_cancelled(cancelled)?;
    let notify=|stage:String|{let _=app.emit("video-caption-progress",Progress{job_id:job.into(),stage});};
    let key=plan_key(audio,duration,language,&model,gpu.is_some());
    let cached=key.as_deref().and_then(|key|cache.lock().ok()?.prior_request(key));
    let mut cues=if let Some(existing)=cached{
        notify("Reused captions from unchanged audio".into());existing
    }else{
        let folder=std::env::temp_dir().join(format!("huelith-caption-{}-{job}",std::process::id()));
        std::fs::create_dir(&folder).map_err(|e|e.to_string())?;let _cleanup=WorkFiles(folder.clone());
        let wav=folder.join("mix.wav");
        notify("Mixing timeline audio…".into());
        media::caption_audio(&wav,audio,duration,cancelled,|p|notify(format!("Mixing timeline audio: {}%",(p*100.) as u32)))?;
        check_cancelled(cancelled)?;
        let cues=Engine{cpu:&executable,gpu:gpu.as_deref(),model:&model,gpu_failed,cache}.transcribe(&wav,language,cancelled,notify)?;
        if let Some(key)=key{cache.lock().map_err(|_|"Caption cache unavailable")?.remember_request(key,cues.clone());}
        cues
    };
    check_cancelled(cancelled)?;
    for (index,cue) in cues.iter_mut().enumerate(){cue.id=format!("{job}:{index}");}
    Ok(cues)
}
#[tauri::command]
pub async fn video_transcribe(app:tauri::AppHandle,state:tauri::State<'_,CaptionJobs>,job_id:String,audio:Vec<AudioSource>,duration:f64,language:String,
    prefer_gpu:Option<bool>)->Result<Vec<CaptionCue>,String>{
    if job_id.is_empty()||job_id.len()>80||!job_id.chars().all(|c|c.is_ascii_alphanumeric()||c=='-'){return Err("Invalid caption job ID".into());}
    if language!="auto"&&(language.len()!=2||!language.chars().all(|c|c.is_ascii_lowercase())){return Err("Choose a supported speech language".into());}
    if !duration.is_finite()||duration<=0.||duration>21600.||audio.is_empty()||audio.len()>4096{return Err("Choose an audible range of up to six hours".into());}
    let cancelled=Arc::new(AtomicBool::new(false));
    {let mut jobs=state.running.lock().map_err(|_|"Caption jobs unavailable")?;if !jobs.is_empty(){return Err("Finish or cancel the running caption job first".into());}jobs.insert(job_id.clone(),cancelled.clone());}
    let worker_id=job_id.clone();let cache=state.cache.clone();let gpu_failed=state.gpu_failed.clone();
    let result=tauri::async_runtime::spawn_blocking(move||recognize(&app,Recognition{job:&worker_id,audio:&audio,duration,language:&language,
        prefer_gpu:prefer_gpu.unwrap_or(true),cancelled:&cancelled,cache:&cache,gpu_failed:&gpu_failed})).await.map_err(|e|e.to_string());
    state.running.lock().map_err(|_|"Caption jobs unavailable")?.remove(&job_id);result?
}
#[tauri::command]
pub fn video_cancel_transcription(state:tauri::State<'_,CaptionJobs>,job_id:String)->Result<(),String>{
    if let Some(job)=state.running.lock().map_err(|_|"Caption jobs unavailable")?.get(&job_id){job.store(true,Ordering::Relaxed);}Ok(())
}
#[cfg(test)]mod tests{
    use super::*;
    #[test]fn transcript_tokens_form_words_with_clip_local_timing(){
        let json=r#"{"transcription":[{"text":"Hello world!","offsets":{"from":1000,"to":3000},"tokens":[{"text":" Hello","offsets":{"from":1000,"to":1500}},{"text":" world","offsets":{"from":1600,"to":2300}},{"text":"!","offsets":{"from":2300,"to":2400}}]}]}"#;
        let cues=parse_transcript(json,4.,"test").unwrap();assert_eq!(cues[0].start,1.);assert_eq!(cues[0].words[1].text,"world!");assert!((cues[0].words[1].start-0.6).abs()<1e-9);assert_eq!(cues[0].words[1].end,1.4);
    }
    #[test]fn short_caption_tail_stays_readable_and_preserves_word_timing(){
        let json=r#"{"transcription":[{"text":"Wait behind the","offsets":{"from":1000,"to":2990}},{"text":"wall.","offsets":{"from":2990,"to":3000},"tokens":[{"text":" wall.","offsets":{"from":2990,"to":3000}}]}]}"#;
        let cues=parse_transcript(json,4.,"test").unwrap();
        assert_eq!(cues.len(),1);
        assert_eq!(cues[0].text,"Wait behind the wall.");
        assert_eq!(cues[0].end,3.);
        assert!((cues[0].words[0].start-1.99).abs()<1e-9);
    }
}
