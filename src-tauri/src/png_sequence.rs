//! Lossless, resumable delivery. Each complete PNG is published atomically;
//! cancellation preserves only verified frames belonging to this exact edit.
use serde::{Deserialize,Serialize};
use std::{collections::HashMap,fs,io::Write,path::{Path,PathBuf},sync::{Arc,Mutex,atomic::{AtomicU64,Ordering}},time::Instant};

#[derive(Clone,Debug,PartialEq,Serialize,Deserialize)]
#[serde(rename_all="camelCase")]
pub struct Settings {directory:String,render_key:String,prefix:String,width:u32,height:u32,fps:u32,frames:u32,transparent:bool}
struct Sequence {settings:Settings,next:u32,bytes:u64,started:Instant}
#[derive(Default)] pub struct PngSequences(Mutex<HashMap<u64,Arc<Mutex<Sequence>>>>);
static NEXT:AtomicU64=AtomicU64::new(1);
#[tauri::command]
pub async fn video_source_revisions(paths:Vec<String>)->Result<Vec<String>,String>{
    if paths.len()>512{return Err("Too many media sources".into());}
    tauri::async_runtime::spawn_blocking(move||paths.into_iter().map(|path|{
        let info=fs::metadata(&path).map_err(|e|format!("Source is unavailable: {path}: {e}"))?;
        let stamp=info.modified().map_err(|e|e.to_string())?.duration_since(std::time::UNIX_EPOCH).map_err(|e|e.to_string())?.as_nanos();
        Ok(format!("{path}:{}:{stamp}",info.len()))
    }).collect()).await.map_err(|e|e.to_string())?
}
#[derive(Serialize)] #[serde(rename_all="camelCase")]
pub struct Started {id:u64,next_frame:u32}

fn publish(source:&Path,target:&Path)->Result<(),String>{
    #[cfg(windows)] {
        use std::os::windows::ffi::OsStrExt;
        use windows::{core::PCWSTR,Win32::Storage::FileSystem::{MoveFileExW,MOVEFILE_WRITE_THROUGH}};
        let from:Vec<u16>=source.as_os_str().encode_wide().chain([0]).collect();
        let to:Vec<u16>=target.as_os_str().encode_wide().chain([0]).collect();
        unsafe{MoveFileExW(PCWSTR(from.as_ptr()),PCWSTR(to.as_ptr()),MOVEFILE_WRITE_THROUGH)}.map_err(|e|e.to_string())
    }
    #[cfg(not(windows))] {fs::hard_link(source,target).and_then(|()|fs::remove_file(source)).map_err(|e|e.to_string())}
}
fn atomic_new(path:&Path,bytes:&[u8])->Result<(),String>{
    let unique=NEXT.fetch_add(1,Ordering::Relaxed);
    let temp=path.with_extension(format!("png-{}-{unique}.partial",std::process::id()));
    let result=(||{
        let mut file=fs::OpenOptions::new().create_new(true).write(true).open(&temp).map_err(|e|e.to_string())?;
        file.write_all(bytes).and_then(|()|file.sync_all()).map_err(|e|e.to_string())?;
        drop(file);publish(&temp,path)
    })();
    if result.is_err(){let _=fs::remove_file(&temp);}result
}
fn validate_png(bytes:&[u8],width:u32,height:u32)->Result<(),String>{
    let dimensions=image::ImageReader::with_format(std::io::Cursor::new(bytes),image::ImageFormat::Png)
        .into_dimensions().map_err(|e|format!("Invalid PNG: {e}"))?;
    if dimensions!=(width,height){return Err("PNG dimensions differ from the sequence".into());}
    // Decode to check compressed data and CRCs, not merely the IHDR/IEND bytes.
    image::load_from_memory_with_format(bytes,image::ImageFormat::Png).map_err(|e|format!("Incomplete PNG: {e}"))?;
    Ok(())
}
fn prepare(mut settings:Settings,resume:bool)->Result<Sequence,String>{
    super::media::check_dimensions(settings.width,settings.height,settings.fps,1)?;
    if settings.frames==0||settings.frames>settings.fps*21600||settings.render_key.len()!=64||
        !settings.render_key.bytes().all(|c|c.is_ascii_hexdigit())||settings.prefix.is_empty()||settings.prefix.len()>90||
        !settings.prefix.bytes().all(|c|c.is_ascii_alphanumeric()||matches!(c,b'-'|b'_')){return Err("Invalid PNG sequence settings".into());}
    let root=PathBuf::from(&settings.directory).canonicalize().map_err(|e|e.to_string())?;
    if !root.is_dir()||!root.file_name().and_then(|n|n.to_str()).is_some_and(|n|n.starts_with("Huelith-")){
        return Err("Choose a dedicated Huelith delivery folder".into());
    }
    settings.directory=root.to_string_lossy().into_owned();
    let manifest=root.join("huelith-png-sequence.json");
    if manifest.exists(){
        if !resume{return Err("This folder already contains a sequence. Choose Resume or a new folder.".into());}
        let previous:Settings=serde_json::from_slice(&fs::read(&manifest).map_err(|e|e.to_string())?).map_err(|e|e.to_string())?;
        if previous!=settings{return Err("This sequence belongs to different edits, media, dimensions or timing. Export to a new folder.".into());}
    }else{
        if fs::read_dir(&root).map_err(|e|e.to_string())?.next().is_some(){return Err("Use an empty delivery folder for a new sequence.".into());}
        atomic_new(&manifest,&serde_json::to_vec_pretty(&settings).map_err(|e|e.to_string())?)?;
    }
    let mut next=0;let mut bytes=0;
    while next<settings.frames{
        let path=root.join(format!("{}-{:07}.png",settings.prefix,next+1));
        match fs::metadata(&path){
            Ok(info) if !info.is_file()||info.len()>40_000_000=>return Err("Invalid or oversized PNG in sequence".into()),
            Ok(_)=>{},
            Err(error) if error.kind()==std::io::ErrorKind::NotFound=>break,
            Err(error)=>return Err(error.to_string()),
        }
        match fs::read(&path){
            Ok(png)=>{validate_png(&png,settings.width,settings.height)?;bytes+=png.len() as u64;next+=1;}
            Err(error) if error.kind()==std::io::ErrorKind::NotFound=>break,
            Err(error)=>return Err(error.to_string()),
        }
    }
    Ok(Sequence{settings,next,bytes,started:Instant::now()})
}
#[tauri::command]
pub async fn video_begin_png_sequence(settings:Settings,resume:bool,state:tauri::State<'_,PngSequences>)->Result<Started,String>{
    let sequence=tauri::async_runtime::spawn_blocking(move||prepare(settings,resume)).await.map_err(|e|e.to_string())??;
    let mut sessions=state.0.lock().map_err(|_|"PNG registry unavailable")?;
    if sessions.len()>=2{return Err("Finish or cancel an active sequence first".into());}
    if sessions.values().any(|s|s.lock().is_ok_and(|s|s.settings.directory==sequence.settings.directory)){
        return Err("This sequence is already exporting".into());
    }
    let id=NEXT.fetch_add(1,Ordering::Relaxed);let next_frame=sequence.next;
    sessions.insert(id,Arc::new(Mutex::new(sequence)));Ok(Started{id,next_frame})
}
#[tauri::command]
pub async fn video_push_png_frame(request:tauri::ipc::Request<'_>,state:tauri::State<'_,PngSequences>)->Result<(),String>{
    let tauri::ipc::InvokeBody::Raw(bytes)=request.body()else{return Err("Binary PNG frame required".into());};
    if bytes.len()<24||bytes.len()>40_000_016||&bytes[..4]!=b"HLPN"{return Err("Invalid PNG envelope".into());}
    let id=u64::from_le_bytes(bytes[4..12].try_into().unwrap());let index=u32::from_le_bytes(bytes[12..16].try_into().unwrap());
    let session=state.0.lock().map_err(|_|"PNG registry unavailable")?.get(&id).cloned().ok_or("PNG sequence closed")?;
    let png=bytes[16..].to_vec();
    tauri::async_runtime::spawn_blocking(move||{
        let mut sequence=session.lock().map_err(|_|"PNG sequence unavailable")?;
        if index!=sequence.next||index>=sequence.settings.frames{return Err("PNG frames must be written in order".into());}
        validate_png(&png,sequence.settings.width,sequence.settings.height)?;
        let path=Path::new(&sequence.settings.directory).join(format!("{}-{:07}.png",sequence.settings.prefix,index+1));
        atomic_new(&path,&png)?;sequence.next+=1;sequence.bytes+=png.len() as u64;Ok(())
    }).await.map_err(|e|e.to_string())?
}
#[tauri::command]
pub fn video_finish_png_sequence(id:u64,state:tauri::State<'_,PngSequences>)->Result<super::media::ExportReport,String>{
    let session=state.0.lock().map_err(|_|"PNG registry unavailable")?.remove(&id).ok_or("PNG sequence closed")?;
    let sequence=session.lock().map_err(|_|"PNG sequence unavailable")?;
    if sequence.next!=sequence.settings.frames{return Err("PNG sequence is incomplete; it can be resumed".into());}
    Ok(super::media::ExportReport{output_path:sequence.settings.directory.clone(),frames_written:sequence.next,
        width:sequence.settings.width,height:sequence.settings.height,fps:sequence.settings.fps,elapsed_ms:sequence.started.elapsed().as_millis(),
        backend:"Lossless PNG sequence",audio_included:false,output_bytes:Some(sequence.bytes)})
}
#[tauri::command]
pub fn video_cancel_png_sequence(id:u64,state:tauri::State<'_,PngSequences>)->Result<(),String>{
    state.0.lock().map_err(|_|"PNG registry unavailable")?.remove(&id);Ok(())
}

#[cfg(test)] mod tests{
    use super::*;
    #[test] fn cancelled_sequence_resumes_only_identical_edits_and_complete_pngs(){
        let root=std::env::temp_dir().join(format!("Huelith-png-test-{}-{}",std::process::id(),NEXT.fetch_add(1,Ordering::Relaxed)));
        fs::create_dir(&root).unwrap();
        let settings=Settings{directory:root.to_string_lossy().into_owned(),render_key:"a".repeat(64),prefix:"frame".into(),width:32,height:16,fps:60,frames:2,transparent:true};
        let sequence=prepare(settings.clone(),false).unwrap();assert_eq!(sequence.next,0);
        let mut png=std::io::Cursor::new(Vec::new());
        image::RgbaImage::from_pixel(32,16,image::Rgba([51,12,200,93])).write_to(&mut png,image::ImageFormat::Png).unwrap();
        atomic_new(&root.join("frame-0000001.png"),png.get_ref()).unwrap();
        let resumed=prepare(settings.clone(),true).unwrap();assert_eq!(resumed.next,1);
        assert!(atomic_new(&root.join("frame-0000001.png"),png.get_ref()).is_err());
        let mut changed=settings.clone();changed.render_key="b".repeat(64);assert!(prepare(changed,true).is_err());
        assert!(prepare(settings.clone(),false).is_err());
        fs::write(root.join("frame-0000002.png"),&png.get_ref()[..28]).unwrap();assert!(prepare(settings,true).is_err());
        fs::remove_file(root.join("frame-0000002.png")).unwrap();fs::remove_file(root.join("frame-0000001.png")).unwrap();
        fs::remove_file(root.join("huelith-png-sequence.json")).unwrap();fs::remove_dir(root).unwrap();
    }
}
