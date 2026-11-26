//! Windows-only decoder and H.264/H.265 MP4 sink writer. No FFmpeg or external child process.
//! Windows Media Foundation APIs are used on a single MTA thread for each invocation.
//! Streaming AVC/HEVC video and explicitly resampled/mixed AAC audio share a clock.
use std::os::windows::ffi::OsStrExt;
use std::collections::HashMap;
use std::io::Read;
use std::path::Path;
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use windows::core::{PCWSTR, Interface, GUID};
use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED};
use windows::Win32::System::Com::StructuredStorage::PROPVARIANT;
use windows::Win32::Media::MediaFoundation::*;
use super::{check_dimensions, ExportReport, PreviewFrame, VideoInfo};
use super::stream::{VideoCodec,EncoderInputPreference};

pub(super) fn available() -> bool { MfRuntime::new().is_ok() }

fn wide(path: &Path) -> Vec<u16> {
    path.as_os_str().encode_wide().chain(std::iter::once(0)).collect()
}
pub(super) fn media_url(path:&Path)->Vec<u16>{
    // Win32 canonicalization adds an extended-path prefix. MF's URL resolver
    // treats that prefix as a network URL, even though File::open accepts it.
    // Keep canonical paths for file operations and pass ordinary drive/UNC
    // syntax only to the MF source reader and sink writer URL entry points.
    let value=path.as_os_str().to_string_lossy();
    let url=if let Some(unc)=value.strip_prefix(r"\\?\UNC\"){format!(r"\\{unc}")}
        else{value.strip_prefix(r"\\?\").unwrap_or(&value).to_owned()};
    url.encode_utf16().chain(std::iter::once(0)).collect()
}
fn media_error(prefix: &str, err: impl std::fmt::Display) -> String { format!("{prefix}: {err}") }
fn rate_pair(value: u64) -> (u32, u32) { ((value >> 32) as u32, (value & 0xffff_ffff) as u32) }
fn packed_pair(a: u32, b: u32) -> u64 { (u64::from(a) << 32) | u64::from(b) }
fn publish_mp4(temporary:&Path,destination:&Path)->Result<(),String>{
    use windows::Win32::Storage::FileSystem::{MoveFileExW,MOVEFILE_WRITE_THROUGH};
    let from=wide(temporary);let to=wide(destination);
    // No REPLACE_EXISTING flag: even two concurrent exports cannot overwrite
    // an output that appeared after the initial existence check.
    unsafe{MoveFileExW(PCWSTR(from.as_ptr()),PCWSTR(to.as_ptr()),MOVEFILE_WRITE_THROUGH)}
        .map_err(|e|media_error("Could not publish MP4 without overwriting another file",e))
}
fn get_dimensions(media_type: &IMFMediaType) -> Result<(u32, u32), String> {
    let (w, h) = rate_pair(unsafe { media_type.GetUINT64(&MF_MT_FRAME_SIZE) }
        .map_err(|e| media_error("Media dimensions unavailable", e))?);
    if w == 0 || h == 0 || w > 3840 || h > 2160 {
        return Err("Media dimensions exceed the Stage B decoder limits".into());
    }
    Ok((w, h))
}

pub(super) struct MfRuntime { started: bool }
impl MfRuntime {
    pub(super) fn new() -> Result<Self, String> {
        unsafe {
            CoInitializeEx(None, COINIT_MULTITHREADED).ok().map_err(|e| media_error("COM initialization failed", e))?;
            if let Err(err) = MFStartup(MF_VERSION, 0) {
                CoUninitialize();
                return Err(media_error("Media Foundation startup failed", err));
            }
        }
        Ok(Self { started: true })
    }
}
impl Drop for MfRuntime {
    fn drop(&mut self) {
        if self.started { unsafe { let _ = MFShutdown(); CoUninitialize(); } }
    }
}

fn open_reader(path: &Path) -> Result<IMFSourceReader, String> {
    let url = media_url(path);
    unsafe {
        let mut attributes = None;
        MFCreateAttributes(&mut attributes, 1).map_err(|e|e.to_string())?;
        let attributes=attributes.ok_or("Cannot create decoder attributes")?;
        attributes.SetUINT32(&MF_SOURCE_READER_ENABLE_VIDEO_PROCESSING, 1).map_err(|e|e.to_string())?;
        MFCreateSourceReaderFromURL(PCWSTR(url.as_ptr()), &attributes)
    }
        .map_err(|e| media_error("Could not open this file using native Windows decoding", e))
}

fn native_video_type(reader: &IMFSourceReader) -> Result<IMFMediaType, String> {
    unsafe { reader.GetNativeMediaType(MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32, 0) }
        .map_err(|e| media_error("No supported video stream found", e))
}

fn video_info(native: &IMFMediaType) -> Result<VideoInfo, String> {
    let (width, height) = get_dimensions(native)?;
    let display_size = visible_aperture(native,(width,height)).map(|(w,h)|[w,h]);
    let (num, den) = unsafe { native.GetUINT64(&MF_MT_FRAME_RATE) }.map(rate_pair).unwrap_or((0, 1));
    let codec=unsafe {native.GetGUID(&MF_MT_SUBTYPE)}.ok().and_then(|subtype| {
        if subtype==MFVideoFormat_H264 {Some("h264")}
        else if subtype==MFVideoFormat_HEVC {Some("hevc")}
        else {None}
    });
    Ok(VideoInfo { width, height, display_size, frame_rate_numerator: num,
        frame_rate_denominator: den.max(1), pixel_format: "Native Media Foundation video".into(),
        codec, duration_100ns: None })
}

fn visible_aperture(media_type:&IMFMediaType,(w,h):(u32,u32))->Option<(u32,u32)>{
    for key in [&MF_MT_MINIMUM_DISPLAY_APERTURE,&MF_MT_GEOMETRIC_APERTURE]{
        let mut bytes=[0u8;16];let mut len=0;
        if unsafe{media_type.GetBlob(key,&mut bytes,Some(&mut len))}.is_err()||len!=16{continue;}
        let offset=|i:usize| i64::from(i16::from_le_bytes([bytes[i+2],bytes[i+3]]))*65536+
            i64::from(u16::from_le_bytes([bytes[i],bytes[i+1]]));
        let x=offset(0);let y=offset(4);
        let width=i32::from_le_bytes(bytes[8..12].try_into().ok()?);
        let height=i32::from_le_bytes(bytes[12..16].try_into().ok()?);
        if x>=0&&y>=0&&width>0&&height>0&&x+i64::from(width)*65536<=i64::from(w)*65536&&
            y+i64::from(height)*65536<=i64::from(h)*65536{
            return Some((width as u32,height as u32));
        }
    }
    None
}

pub fn probe(path: &Path) -> Result<VideoInfo, String> {
    let _runtime = MfRuntime::new()?;
    let reader = open_reader(path)?;
    let mut info=video_info(&native_video_type(&reader)?)?;
    info.duration_100ns=unsafe{reader.GetPresentationAttribute(MF_SOURCE_READER_MEDIASOURCE.0 as u32,&MF_PD_DURATION)}
        .ok().and_then(|v|u64::try_from(&v).ok());
    Ok(info)
}

/// Configure an RGB32 software-decoded output. Media Foundation may reject a
/// file if the operating system does not provide a decoder for its codec.
fn configure_rgb_reader(reader: &IMFSourceReader) -> Result<(u32, u32, u32), String> {
    let source = native_video_type(reader)?;
    let (width, height) = get_dimensions(&source)?;
    let (n, d) = unsafe { source.GetUINT64(&MF_MT_FRAME_RATE) }.map(rate_pair).unwrap_or((30, 1));
    let fps = if n == 0 || d == 0 { 30 } else { ((n as f64 / d as f64).round() as u32).clamp(1, 120) };
    unsafe {
        reader.SetStreamSelection(MF_SOURCE_READER_ALL_STREAMS.0 as u32, false)
            .map_err(|e| media_error("Cannot select video stream", e))?;
        reader.SetStreamSelection(MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32, true)
            .map_err(|e| media_error("Cannot enable video stream", e))?;
        let fmt = MFCreateMediaType().map_err(|e| e.to_string())?;
        fmt.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video).map_err(|e| e.to_string())?;
        fmt.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_RGB32).map_err(|e| e.to_string())?;
        reader.SetCurrentMediaType(MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32, None, &fmt)
            .map_err(|e| media_error("Windows cannot convert this video to RGB32", e))?;
    }
    Ok((width, height, fps))
}

/// RGB32 from Media Foundation is a B,G,R,unused-byte image. Row orientation
/// is made explicit so the renderer receives top-down RGBA regardless of sink.
fn decoded_stride(reader:&IMFSourceReader,width:u32)->i32{
    unsafe{reader.GetCurrentMediaType(MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32)}.ok()
        .and_then(|m|unsafe{m.GetUINT32(&MF_MT_DEFAULT_STRIDE)}.ok()).map(|v|v as i32).unwrap_or(-(width as i32*4))
}
fn copy_rgb_sample(sample: &IMFSample, width: u32, height: u32, default_stride:i32) -> Result<Vec<u8>, String> {
    let required = (width as usize).checked_mul(height as usize).and_then(|n| n.checked_mul(4))
        .ok_or("RGB32 frame overflow")?;
    let buffer = unsafe { sample.ConvertToContiguousBuffer() }.map_err(|e| e.to_string())?;
    if let Ok(two_d)=buffer.cast::<IMF2DBuffer2>(){
        // Lock2D implies read AND write: a DXGI buffer can copy the entire
        // unchanged image back to the GPU on Unlock2D. Exports only read it.
        // The read-only lock removes that upload and its synchronization.
        let mut row_zero=std::ptr::null_mut();let mut pitch=0i32;
        let mut start=std::ptr::null_mut();let mut len=0u32;
        unsafe{two_d.Lock2DSize(MF2DBuffer_LockFlags_Read,&mut row_zero,&mut pitch,&mut start,&mut len)}.map_err(|e|e.to_string())?;
        let result=(||{
            if row_zero.is_null()||start.is_null()||pitch.unsigned_abs()<width*4||len>40_000_000{
                return Err("Invalid read-only decoded image layout".to_string());
            }
            let row_bytes=width as usize*4;let lo=start as usize as i128;let hi=lo+len as i128;
            let mut rgba=vec![0;required];
            for y in 0..height as usize{
                let address=row_zero as usize as i128+y as i128*pitch as i128;
                if address<lo||address+row_bytes as i128>hi{return Err("Decoded scanline exceeds its buffer".into());}
                let input=unsafe{std::slice::from_raw_parts(address as usize as *const u8,row_bytes)};
                super::pixel_convert::bgrx_to_rgba(input,&mut rgba[y*row_bytes..(y+1)*row_bytes]).map_err(str::to_owned)?;
            }
            Ok(rgba)
        })();
        let _=unsafe{two_d.Unlock2D()};return result;
    }
    if let Ok(two_d)=buffer.cast::<IMF2DBuffer>() {
        let mut row_zero=std::ptr::null_mut();let mut pitch=0i32;
        unsafe{two_d.Lock2D(&mut row_zero,&mut pitch)}.map_err(|e|e.to_string())?;
        let result=(||{
            if row_zero.is_null()||pitch.unsigned_abs()<(width*4)||pitch.unsigned_abs()>40_000_000{return Err("Invalid decoded image stride".to_string());}
            let mut rgba=vec![0;required];
            let row_bytes=width as usize*4;
            if (pitch.unsigned_abs() as usize).checked_mul(height as usize).is_none_or(|total|total>40_000_000){
                return Err("Decoded frame pitch exceeds the bounded frame memory".into());
            }
            for y in 0..height as usize {
                // SAFETY: IMF2DBuffer::Lock2D gives a pointer to the top row;
                // each signed pitch points to a valid subsequent scanline.
                let input=unsafe{std::slice::from_raw_parts(row_zero.offset(y as isize*pitch as isize),row_bytes)};
                let output=&mut rgba[y*row_bytes..(y+1)*row_bytes];
                super::pixel_convert::bgrx_to_rgba(input,output).map_err(str::to_owned)?;
            }
            Ok(rgba)
        })();
        let _=unsafe{two_d.Unlock2D()};return result;
    }
    let len = unsafe { buffer.GetCurrentLength() }.map_err(|e| e.to_string())? as usize;
    if len < required || len > 40_000_000 { return Err("Decoded buffer size is inconsistent with video dimensions".into()); }
    let mut ptr = std::ptr::null_mut();
    unsafe { buffer.Lock(&mut ptr, None, None) }.map_err(|e| e.to_string())?;
    let result = (|| {
        if ptr.is_null() { return Err("Decoded frame buffer is null".to_string()); }
        let bytes = unsafe { std::slice::from_raw_parts(ptr, len) };
        let mut rgba = vec![0u8; required];
        let stride = default_stride.unsigned_abs() as usize;
        if stride<width as usize*4||stride*height as usize>len{return Err("Decoded RGB stride exceeds its buffer".into());}
        for y in 0..height as usize {
            let row = if default_stride<0{height as usize-1-y}else{y} * stride;
            let dst = y * width as usize*4;
            let row_bytes=width as usize*4;
            super::pixel_convert::bgrx_to_rgba(&bytes[row..row+row_bytes],&mut rgba[dst..dst+row_bytes])
                .map_err(str::to_owned)?;
        }
        Ok(rgba)
    })();
    let _ = unsafe { buffer.Unlock() };
    result
}

pub fn decode_preview(path: &Path) -> Result<PreviewFrame, String> {
    let _runtime = MfRuntime::new()?;
    let reader = open_reader(path)?;
    let (width, height, _) = configure_rgb_reader(&reader)?;
    for _ in 0..64 {
        let mut flags = 0u32;
        let mut sample = None;
        unsafe { reader.ReadSample(MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32, 0, None,
            Some(&mut flags), None, Some(&mut sample)) }.map_err(|e| e.to_string())?;
        if flags & (MF_SOURCE_READERF_ENDOFSTREAM.0 as u32) != 0 { break; } // MF_SOURCE_READERF_ENDOFSTREAM
        if let Some(frame) = sample {
            let rgba = copy_rgb_sample(&frame, width, height,decoded_stride(&reader,width))?;
            let scale = f64::min(640.0 / width as f64, 360.0 / height as f64).min(1.0);
            let out_w = (width as f64 * scale).floor().max(1.0) as u32;
            let out_h = (height as f64 * scale).floor().max(1.0) as u32;
            let mut resized = vec![0u8; out_w as usize * out_h as usize * 4];
            for y in 0..out_h as usize {
                let sy = y * height as usize / out_h as usize;
                for x in 0..out_w as usize {
                    let sx = x * width as usize / out_w as usize;
                    let src = (sy * width as usize + sx) * 4;
                    let dst = (y * out_w as usize + x) * 4;
                    resized[dst..dst+4].copy_from_slice(&rgba[src..src+4]);
                }
            }
            return Ok(PreviewFrame { width: out_w, height: out_h, rgba: resized });
        }
    }
    Err("No decodable video frames found".into())
}

fn reader_frame_duration(reader:&IMFSourceReader)->i64{
    unsafe{reader.GetCurrentMediaType(MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32)}.ok()
        .and_then(|format|unsafe{format.GetUINT64(&MF_MT_FRAME_RATE)}.ok()).map(rate_pair)
        .filter(|(n,d)|*n>0&&*d>0).map(|(n,d)|((10_000_000.0*d as f64/n as f64).round() as i64).max(1)).unwrap_or(333_333)
}
/// Persistent frame reader. It must be created, used and dropped on the same
/// MTA thread owned by the native timeline renderer because COM interfaces are thread bound.
/// Every request is for a source-local timestamp, not timeline time.
pub(super) struct NativeFrameReader {
    last_sample:Option<IMFSample>,
    reader:IMFSourceReader,
    width:u32,height:u32,stride:i32,frame_duration:i64,
    last_timestamp:Option<i64>,
    last_duration:i64,
    last_rgba:std::sync::Arc<Vec<u8>>,
    path:std::path::PathBuf,
    _decode_device:Option<super::gpu_decode::D3dDecodeDevice>,
    // Struct fields drop in declaration order: release the COM decoder before
    // MFShutdown/CoUninitialize. The old order could crash after a full export.
    _runtime:MfRuntime,
}
impl NativeFrameReader {
    pub fn open(path:&Path)->Result<Self,String>{
        let runtime=MfRuntime::new()?;
        let accelerated=if std::env::var("HUELITH_VIDEO_DECODE").is_ok_and(|v|v=="software"){None}else{
            super::gpu_decode::rgb_reader(path).ok().and_then(|(reader,device)|
                configure_rgb_reader(&reader).ok().map(|size|(reader,Some(device),size)))
        };
        let (reader,device,(width,height,_fps))=match accelerated{
            Some(result)=>result,
            None=>{let reader=open_reader(path)?;let size=configure_rgb_reader(&reader)?;(reader,None,size)}
        };
        Ok(Self::configured(path,runtime,reader,device,width,height))
    }
    pub(super) fn on_device(path:&Path,device:&super::gpu_decode::D3dDecodeDevice)->Result<Self,String>{
        let runtime=MfRuntime::new()?;
        let reader=super::gpu_decode::rgb_reader_on(path,device)?;
        let (width,height,_)=configure_rgb_reader(&reader)?;
        Ok(Self::configured(path,runtime,reader,Some(device.clone()),width,height))
    }
    pub(super) fn software(path:&Path)->Result<Self,String>{
        let runtime=MfRuntime::new()?;
        let reader=open_reader(path)?;
        let (width,height,_)=configure_rgb_reader(&reader)?;
        Ok(Self::configured(path,runtime,reader,None,width,height))
    }
    fn configured(path:&Path,runtime:MfRuntime,reader:IMFSourceReader,
        device:Option<super::gpu_decode::D3dDecodeDevice>,width:u32,height:u32)->Self {
        let stride=decoded_stride(&reader,width);
        let frame_duration=reader_frame_duration(&reader);
        Self{_runtime:runtime,reader,width,height,stride,frame_duration,last_duration:frame_duration,path:path.to_path_buf(),_decode_device:device,
            last_sample:None,last_timestamp:None,last_rgba:std::sync::Arc::new(Vec::new())}
    }
    pub fn decode_at(&mut self,time:f64)->Result<Vec<u8>,String>{
        self.frame_at(time)?;Ok(self.packet())
    }
    pub fn frame_at(&mut self,time:f64)->Result<(std::sync::Arc<Vec<u8>>,u32,u32),String>{
        self.advance(time)?;
        Ok((std::sync::Arc::clone(&self.last_rgba),self.width,self.height))
    }
    fn ensure_pixels(&mut self)->Result<(),String>{
        if self.last_rgba.is_empty(){
            let sample=self.last_sample.as_ref().ok_or("Decoded sample is missing")?;
            self.last_rgba=std::sync::Arc::new(copy_rgb_sample(sample,self.width,self.height,self.stride)?);
        }
        Ok(())
    }
    pub(super) fn sample_at(&mut self,time:f64)->Result<(&IMFSample,u32,u32),String>{
        self.advance_inner(time)?;
        Ok((self.last_sample.as_ref().ok_or("Decoded sample is missing")?,self.width,self.height))
    }
    fn advance(&mut self,time:f64)->Result<(),String>{
        let result=self.advance_inner(time).and_then(|()|self.ensure_pixels());
        if result.is_err()&&self._decode_device.is_some(){
            // Some codecs negotiate RGB32 but cannot map a driver surface.
            // Retry the same timestamp once through the verified software
            // decoder, rather than omitting the frame or failing an edit.
            let reader=open_reader(&self.path)?;
            let (width,height,_fps)=configure_rgb_reader(&reader)?;
            self.last_sample=None;self.reader=reader;self._decode_device=None;
            self.width=width;self.height=height;self.stride=decoded_stride(&self.reader,width);
            self.frame_duration=reader_frame_duration(&self.reader);self.last_timestamp=None;
            return self.advance_inner(time).and_then(|()|self.ensure_pixels());
        }
        result
    }
    fn advance_inner(&mut self,time:f64)->Result<(),String>{
        if !time.is_finite()||!(0.0..=21600.0).contains(&time){return Err("Invalid source timestamp".into());}
        let target=(time*10_000_000.0).floor() as i64;
        let frame_duration=self.frame_duration;
        if let Some(last)=self.last_timestamp {
            if last<=target+1&&target+1<last.saturating_add(self.last_duration)&&self.last_sample.is_some(){
                return Ok(());
            }
        }
        let needs_seek=self.last_timestamp.is_none_or(|last|target+1<last||target-last>10_000_000);
        if needs_seek {
            // Ask for the preceding frame boundary so Media Foundation can
            // seek to a keyframe, then advance to the precise requested sample.
            let position=PROPVARIANT::from(target.saturating_sub(frame_duration).max(0));
            unsafe{self.reader.SetCurrentPosition(&GUID::zeroed(),&position)}
                .map_err(|error|media_error("Cannot seek native video reader",error))?;
        }
        for _ in 0..600 {
            let mut flags=0u32;
            let mut timestamp=0i64;
            let mut sample=None;
            unsafe{self.reader.ReadSample(MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32,0,None,
                Some(&mut flags),Some(&mut timestamp),Some(&mut sample))}
                .map_err(|error|media_error("Native frame decoder failed",error))?;
            if flags&(MF_SOURCE_READERF_CURRENTMEDIATYPECHANGED.0 as u32)!=0{
                let format=unsafe{self.reader.GetCurrentMediaType(MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32)}.map_err(|e|e.to_string())?;
                let (width,height)=get_dimensions(&format)?;
                if width==0||height==0||width>3840||height>2160{return Err("Changed source dimensions exceed render limits".into());}
                self.width=width;self.height=height;self.stride=decoded_stride(&self.reader,width);
                self.frame_duration=reader_frame_duration(&self.reader);
            }
            if flags&(MF_SOURCE_READERF_ENDOFSTREAM.0 as u32)!=0{return Err("Video ended before the requested frame".into());}
            if let Some(frame)=sample {
                // The source sample covers a duration. Pick it only if its
                // presentation interval contains the requested timestamp.
                let duration=unsafe{frame.GetSampleDuration()}.ok().filter(|duration|*duration>0).unwrap_or(self.frame_duration);
                if timestamp.saturating_add(duration)<=target+1 {continue;}
                self.last_sample=Some(frame);
                if !self.last_rgba.is_empty(){self.last_rgba=std::sync::Arc::new(Vec::new());}
                self.last_duration=duration;
                self.last_timestamp=Some(timestamp);
                return Ok(());
            }
        }
        Err("Native decoder did not reach the requested video frame".into())
    }
    fn packet(&self)->Vec<u8>{
        // Little-endian width/height header followed by top-down tight RGBA8.
        let mut bytes=Vec::with_capacity(8+self.last_rgba.len());
        bytes.extend_from_slice(&self.width.to_le_bytes());
        bytes.extend_from_slice(&self.height.to_le_bytes());
        bytes.extend_from_slice(&self.last_rgba);
        bytes
    }
}

/// H.264/HEVC MP4 sink writer with a proven RGB32 H.264 path and an optional
/// native NV12 path for Windows hardware encoding trials.
#[derive(Clone,Copy)]
enum EncoderInput{Rgb32,Nv12}
struct Encoder {
    input_kind:EncoderInput,
    writer: IMFSinkWriter,
    stream: u32,
    width: u32,
    height: u32,
    fps: u32,
    audio_stream: Option<u32>,
}
impl Encoder {
    fn new(path: &Path, width: u32, height: u32, fps: u32) -> Result<Self, String> {
        Self::new_av(path,width,height,fps,false,None,VideoCodec::H264,EncoderInputPreference::Compatible)
    }
    fn new_av(path:&Path,width:u32,height:u32,fps:u32,audio:bool,bitrate:Option<u32>,codec:VideoCodec,encoder_input:EncoderInputPreference)->Result<Self,String>{
        Self::new_av_on(path,width,height,fps,audio,bitrate,codec,encoder_input,None)
    }
    fn new_av_on(path:&Path,width:u32,height:u32,fps:u32,audio:bool,bitrate:Option<u32>,codec:VideoCodec,
        encoder_input:EncoderInputPreference,manager:Option<&IMFDXGIDeviceManager>)->Result<Self,String>{
        check_dimensions(width,height,fps,1)?;
        let wide_output = media_url(path);
        unsafe {
            // Offline export: disable Media Foundation's *real-time rate*
            // throttle. By default WriteSample can deliberately block to
            // prevent applications from submitting frames faster than playback.
            // This is an export sink, not a realtime video display sink.
            // Hardware transforms remain permitted (selection is verified
            // separately; this does NOT claim hardware encoding or zero copy).
            let mut attributes=None;
            MFCreateAttributes(&mut attributes,2).map_err(|e|e.to_string())?;
            let encoder_attributes=attributes.ok_or("Cannot create encoder attributes")?;
            encoder_attributes.SetUINT32(&MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS,1)
                .map_err(|e|e.to_string())?;
            encoder_attributes.SetUINT32(&MF_SINK_WRITER_DISABLE_THROTTLING,1)
                .map_err(|e|e.to_string())?;
            if let Some(manager)=manager {
                encoder_attributes.SetUnknown(&MF_SINK_WRITER_D3D_MANAGER,manager).map_err(|e|e.to_string())?;
            }
            let writer=MFCreateSinkWriterFromURL(PCWSTR(wide_output.as_ptr()),
                None::<&IMFByteStream>,Some(&encoder_attributes))
                .map_err(|e| media_error("Windows unthrottled MP4 sink initialization failed", e))?;
            let out = MFCreateMediaType().map_err(|e| e.to_string())?;
            out.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video).map_err(|e| e.to_string())?;
            out.SetGUID(&MF_MT_SUBTYPE,match codec {
                VideoCodec::H264=>&MFVideoFormat_H264,
                VideoCodec::Hevc=>&MFVideoFormat_HEVC,
            }).map_err(|e|e.to_string())?;
            if codec==VideoCodec::Hevc {
                // HEVC Main profile, 8-bit 4:2:0. Windows eAVEncH265VProfile
                // enumeration: unknown=0, Main_420_8=1.
                out.SetUINT32(&MF_MT_VIDEO_PROFILE,1)
                    .map_err(|e|format!("HEVC Main profile configuration failed: {e}"))?;
            }
            out.SetUINT32(&MF_MT_AVG_BITRATE, bitrate.unwrap_or((width as u64 * height as u64 * fps as u64 / 15).clamp(2_000_000, 30_000_000) as u32))
                .map_err(|e| e.to_string())?;
            out.SetUINT32(&MF_MT_INTERLACE_MODE, 2).map_err(|e| e.to_string())?;
            out.SetUINT64(&MF_MT_FRAME_SIZE, packed_pair(width,height)).map_err(|e| e.to_string())?;
            out.SetUINT64(&MF_MT_FRAME_RATE, packed_pair(fps,1)).map_err(|e| e.to_string())?;
            out.SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, packed_pair(1,1)).map_err(|e| e.to_string())?;
            if manager.is_some(){set_rec709(&out)?;}
            let stream = writer.AddStream(&out).map_err(|e|media_error(
                match codec {VideoCodec::H264=>"H.264 encoder unavailable",VideoCodec::Hevc=>
                    "H.265 / HEVC encoder unavailable on this Windows installation or GPU"},e))?;
            // NV12 is the preferred input for the hardware H.264 MFT. RGB32
            // traditionally incurs a hidden RGB->YUV conversion inside MF.
            // RGB32 remains the default until Windows visual parity and
            // throughput comparisons certify NV12 across common GPU drivers.
            // Use HUELITH_ENCODER_INPUT=auto to try NV12 with fallback,
            // or =nv12 to fail closed if native NV12 is unsupported.
            let preference=if manager.is_some(){"nv12".into()}else{std::env::var("HUELITH_ENCODER_INPUT")
                .unwrap_or_else(|_|match (codec,encoder_input) {
                    (VideoCodec::Hevc,_)=>"nv12",
                    (_,EncoderInputPreference::Auto)=>"auto",
                    (_,EncoderInputPreference::Nv12)=>"nv12",
                    (_,EncoderInputPreference::Compatible)=>"rgb32",
                }.to_string()).to_ascii_lowercase()};
            if codec==VideoCodec::Hevc&&preference=="rgb32" {
                return Err("HEVC requires a YUV input; remove HUELITH_ENCODER_INPUT=rgb32 or choose NV12".into());
            }
            let set_input=|kind:EncoderInput|->Result<(),String>{
                let input=MFCreateMediaType().map_err(|e|e.to_string())?;
                input.SetGUID(&MF_MT_MAJOR_TYPE,&MFMediaType_Video).map_err(|e|e.to_string())?;
                input.SetGUID(&MF_MT_SUBTYPE,match kind{EncoderInput::Rgb32=>&MFVideoFormat_RGB32,
                    EncoderInput::Nv12=>&MFVideoFormat_NV12}).map_err(|e|e.to_string())?;
                input.SetUINT32(&MF_MT_DEFAULT_STRIDE,match kind{EncoderInput::Rgb32=>width*4,
                    EncoderInput::Nv12=>width}).map_err(|e|e.to_string())?;
                input.SetUINT32(&MF_MT_INTERLACE_MODE,2).map_err(|e|e.to_string())?;
                input.SetUINT64(&MF_MT_FRAME_SIZE,packed_pair(width,height)).map_err(|e|e.to_string())?;
                input.SetUINT64(&MF_MT_FRAME_RATE,packed_pair(fps,1)).map_err(|e|e.to_string())?;
                if manager.is_some(){set_rec709(&input)?;}
                input.SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO,packed_pair(1,1)).map_err(|e|e.to_string())?;
                writer.SetInputMediaType(stream,&input,None::<&IMFAttributes>)
                    .map_err(|e|media_error("Input format negotiation failed",e))
            };
            let input_kind=if preference=="rgb32"{set_input(EncoderInput::Rgb32)?;EncoderInput::Rgb32}
                else{match set_input(EncoderInput::Nv12){Ok(())=>EncoderInput::Nv12,
                    Err(error) if codec==VideoCodec::Hevc=>return Err(format!("HEVC NV12 input unavailable: {error}")),
                    Err(error) if preference=="nv12"=>return Err(error),
                    Err(_)=>{set_input(EncoderInput::Rgb32)?;EncoderInput::Rgb32}}};
            let audio_stream=if audio {
                let output=MFCreateMediaType().map_err(|e|e.to_string())?;
                output.SetGUID(&MF_MT_MAJOR_TYPE,&MFMediaType_Audio).map_err(|e|e.to_string())?;
                output.SetGUID(&MF_MT_SUBTYPE,&MFAudioFormat_AAC).map_err(|e|e.to_string())?;
                output.SetUINT32(&MF_MT_AUDIO_NUM_CHANNELS,2).map_err(|e|e.to_string())?;
                output.SetUINT32(&MF_MT_AUDIO_SAMPLES_PER_SECOND,48_000).map_err(|e|e.to_string())?;
                output.SetUINT32(&MF_MT_AUDIO_BITS_PER_SAMPLE,16).map_err(|e|e.to_string())?;
                output.SetUINT32(&MF_MT_AUDIO_AVG_BYTES_PER_SECOND,24_000).map_err(|e|e.to_string())?;
                output.SetUINT32(&MF_MT_AAC_PAYLOAD_TYPE,0).map_err(|e|e.to_string())?;
                let audio_index=writer.AddStream(&output).map_err(|e|media_error("AAC encoder is unavailable",e))?;
                let pcm=pcm_media_type(48_000,2)?;
                writer.SetInputMediaType(audio_index,&pcm,None::<&IMFAttributes>).map_err(|e|media_error("PCM-to-AAC conversion unavailable",e))?;
                Some(audio_index)
            }else{None};
            writer.BeginWriting().map_err(|e|media_error(
                match codec {VideoCodec::H264=>"H.264 encoder could not start",
                    VideoCodec::Hevc=>"HEVC encoder could not start (check Windows codec support)"},e))?;
            Ok(Self {input_kind, writer, stream, width,height,fps,audio_stream })
        }
    }
    fn write_rgba(&self, rgba: &[u8], frame_index: u32) -> Result<(), String> {
        self.write_rgba_stages(rgba, frame_index).map(|_| ())
    }
    fn write_rgba_stages(&self, rgba: &[u8], frame_index: u32)
        -> Result<super::stream::NativeFrameStages, String> {
        let pixels=self.width as usize*self.height as usize;
        if rgba.len()!=pixels*4 {return Err("Frame data is not width × height × RGBA".into());}
        let len=match self.input_kind{EncoderInput::Rgb32=>pixels*4,EncoderInput::Nv12=>pixels*3/2};
        let mut stages = super::stream::NativeFrameStages::default();
        unsafe {
            let buffer_started = Instant::now();
            let buf = MFCreateMemoryBuffer(len as u32).map_err(|e| e.to_string())?;
            let mut ptr = std::ptr::null_mut();
            buf.Lock(&mut ptr, None, None).map_err(|e| e.to_string())?;
            if ptr.is_null() { let _ = buf.Unlock(); return Err("Encoder buffer is null".into()); }
            stages.buffer_ms = buffer_started.elapsed().as_secs_f64() * 1000.0;
            // Pixel conversion is the largest avoidable CPU operation in the
            // old encoder. The new kernel uses an exact opaque SSSE3 fast path
            // and the original premultiplied black composition for alpha.
            let convert_started = Instant::now();
            let output = std::slice::from_raw_parts_mut(ptr, len);
            let conversion=match self.input_kind{
                EncoderInput::Rgb32=>super::pixel_convert::rgba_to_bgrx(rgba,output),
                EncoderInput::Nv12=>super::pixel_convert::rgba_to_nv12(rgba,output,self.width,self.height),
            };
            let unlock = buf.Unlock();
            conversion.map_err(|error|error.to_string())?;
            unlock.map_err(|e|e.to_string())?;
            stages.convert_ms = convert_started.elapsed().as_secs_f64() * 1000.0;
            stages.input_format=Some(match self.input_kind{EncoderInput::Rgb32=>"RGB32",EncoderInput::Nv12=>"NV12"});
            let write_started = Instant::now();
            buf.SetCurrentLength(len as u32).map_err(|e| e.to_string())?;
            let sample = MFCreateSample().map_err(|e| e.to_string())?;
            sample.AddBuffer(&buf).map_err(|e| e.to_string())?;
            let timestamp = (frame_index as i64) * 10_000_000 / i64::from(self.fps);
            let next = (frame_index as i64 + 1) * 10_000_000 / i64::from(self.fps);
            sample.SetSampleTime(timestamp).map_err(|e| e.to_string())?;
            sample.SetSampleDuration(next - timestamp).map_err(|e| e.to_string())?;
            self.writer.WriteSample(self.stream, &sample)
                .map_err(|e| media_error("Video encoding failed", e))?;
            stages.submit_ms = write_started.elapsed().as_secs_f64() * 1000.0;
        }
        Ok(stages)
    }
    fn finish(&self) -> Result<(), String> {
        unsafe { self.writer.Finalize() }.map_err(|e| media_error("MP4 finalization failed",e))
    }
    fn write_pcm(&self,bytes:&[u8],first_sample:u64)->Result<(),String>{
        let Some(stream)=self.audio_stream else{return Ok(());};
        if bytes.is_empty()||bytes.len()%4!=0{return Err("Invalid stereo PCM block".into());}
        let sample=memory_sample(bytes)?;
        let first=(first_sample*10_000_000/48_000) as i64;
        let next=((first_sample+bytes.len() as u64/4)*10_000_000/48_000) as i64;
        unsafe{
            sample.SetSampleTime(first).map_err(|e|e.to_string())?;
            sample.SetSampleDuration(next-first).map_err(|e|e.to_string())?;
            self.writer.WriteSample(stream,&sample).map_err(|e|media_error("AAC encoding failed",e))?;
        }
        Ok(())
    }
}

fn set_rec709(format:&IMFMediaType)->Result<(),String>{
    unsafe {
        format.SetUINT32(&MF_MT_VIDEO_PRIMARIES,MFVideoPrimaries_BT709.0 as u32).map_err(|e|e.to_string())?;
        format.SetUINT32(&MF_MT_TRANSFER_FUNCTION,MFVideoTransFunc_709.0 as u32).map_err(|e|e.to_string())?;
        format.SetUINT32(&MF_MT_YUV_MATRIX,MFVideoTransferMatrix_BT709.0 as u32).map_err(|e|e.to_string())?;
        format.SetUINT32(&MF_MT_VIDEO_NOMINAL_RANGE,MFNominalRange_16_235.0 as u32).map_err(|e|e.to_string())?;
    }
    Ok(())
}

fn transactional_export(
    destination: &Path, width: u32,height:u32,fps:u32,
    mut render_frame: impl FnMut(u32, &mut [u8]) -> Result<bool,String>,
) -> Result<ExportReport,String> {
    let since = Instant::now();
    let nonce = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos();
    let temporary = destination.with_file_name(format!(".huelith-media-{nonce}.mp4"));
    let process = (|| {
        let encoder = Encoder::new(&temporary,width,height,fps)?;
        let mut rgba = vec![0u8; width as usize * height as usize * 4];
        let mut count = 0u32;
        while count < 18000 {
            if !render_frame(count, &mut rgba)? { break; }
            encoder.write_rgba(&rgba, count)?;
            count += 1;
        }
        if count == 18000 && render_frame(count, &mut rgba)? {
            return Err("Video exceeds the 18,000-frame safety limit; export aborted without publishing a truncated file".into());
        }
        if count == 0 { return Err("No frames to encode".into()); }
        encoder.finish()?;
        drop(encoder);
        if destination.exists() { return Err("Output file already exists; refusing to overwrite".into()); }
        // Measure the finalized temporary, then atomically publish it. A
        // missing or empty MP4 must never be labelled a successful render.
        let output_bytes=std::fs::metadata(&temporary)
            .map_err(|e|format!("Cannot inspect finalized MP4: {e}"))?.len();
        if output_bytes==0{return Err("Encoder wrote an empty MP4".into());}
        publish_mp4(&temporary,destination)?;
        Ok(ExportReport { output_path: destination.display().to_string(), frames_written:count,
            width,height,fps,elapsed_ms: since.elapsed().as_millis(),backend:"Windows Media Foundation", audio_included:false,
            output_bytes:Some(output_bytes) })
    })();
    if process.is_err() { let _ = std::fs::remove_file(&temporary); }
    process
}

pub fn test_pattern(dest: &Path,width:u32,height:u32,fps:u32,frames:u32) -> Result<ExportReport,String> {
    let _runtime = MfRuntime::new()?;
    transactional_export(dest,width,height,fps,|index,rgba|{
        if index >= frames { return Ok(false); }
        // Deterministic moving pattern and alpha-composited geometry.
        let t = index as f32 / fps as f32;
        let cx = ((t * 120.0) as u32) % width;
        for y in 0..height {
            for x in 0..width {
                let p = ((y * width + x) * 4) as usize;
                let bright = (x as f32 / width as f32 * 190.0) as u8;
                let bar = (x as i32 - cx as i32).abs() < 48;
                rgba[p] = if bar { 245 } else { bright };
                rgba[p+1] = if bar { 70 } else { (y * 180 / height) as u8 };
                rgba[p+2] = if bar { 235 } else { 130 };
                rgba[p+3] = 255;
            }
        }
        Ok(true)
    })
}

pub fn transcode(source: &Path, dest: &Path) -> Result<ExportReport,String> {
    let _runtime = MfRuntime::new()?;
    let reader = open_reader(source)?;
    let (width,height,fps) = configure_rgb_reader(&reader)?;
    check_dimensions(width,height,fps,1)?;
    let mut done = false;
    transactional_export(dest,width,height,fps, |_index, rgba|{
        if done { return Ok(false); }
        for _ in 0..128 { // Skip transient null samples, but avoid infinite loops.
            let mut flags = 0u32;
            let mut sample = None;
            unsafe { reader.ReadSample(MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32,0,None,
                Some(&mut flags), None, Some(&mut sample)) }.map_err(|e| e.to_string())?;
            if flags & (MF_SOURCE_READERF_ENDOFSTREAM.0 as u32) != 0 { done = true; return Ok(false); }
            if let Some(sample) = sample {
                let decoded = copy_rgb_sample(&sample,width,height,decoded_stride(&reader,width))?;
                if decoded.len()!=rgba.len() { return Err("Decoded dimensions changed during transcode".into()); }
                rgba.copy_from_slice(&decoded);
                return Ok(true);
            }
        }
        Err("Native decoder produced too many empty samples".into())
    })
}

/// Production-facing frame-source seam for Animation Studio and future Video
/// Editor compositing. A single frame buffer is reused for the entire export.
pub fn encode_rgba_sequence(source:&Path,dest:&Path,width:u32,height:u32,fps:u32,frames:u32)
    -> Result<ExportReport,String> {
    let _runtime = MfRuntime::new()?;
    let mut stream = std::fs::File::open(source).map_err(|e|e.to_string())?;
    let mut remaining = frames;
    transactional_export(dest,width,height,fps, |_index, rgba| {
        if remaining == 0 { return Ok(false); }
        stream.read_exact(rgba).map_err(|e| format!("Incomplete frame sequence: {e}"))?;
        remaining -= 1;
        Ok(true)
    })
}

fn pcm_media_type(rate:u32,channels:u32)->Result<IMFMediaType,String>{
    unsafe{
        let media=MFCreateMediaType().map_err(|e|e.to_string())?;
        media.SetGUID(&MF_MT_MAJOR_TYPE,&MFMediaType_Audio).map_err(|e|e.to_string())?;
        media.SetGUID(&MF_MT_SUBTYPE,&MFAudioFormat_PCM).map_err(|e|e.to_string())?;
        media.SetUINT32(&MF_MT_AUDIO_NUM_CHANNELS,channels).map_err(|e|e.to_string())?;
        media.SetUINT32(&MF_MT_AUDIO_SAMPLES_PER_SECOND,rate).map_err(|e|e.to_string())?;
        media.SetUINT32(&MF_MT_AUDIO_BITS_PER_SAMPLE,16).map_err(|e|e.to_string())?;
        media.SetUINT32(&MF_MT_AUDIO_BLOCK_ALIGNMENT,channels*2).map_err(|e|e.to_string())?;
        media.SetUINT32(&MF_MT_AUDIO_AVG_BYTES_PER_SECOND,rate*channels*2).map_err(|e|e.to_string())?;
        Ok(media)
    }
}
fn memory_sample(bytes:&[u8])->Result<IMFSample,String>{
    unsafe{
        let buffer=MFCreateMemoryBuffer(bytes.len() as u32).map_err(|e|e.to_string())?;
        let mut ptr=std::ptr::null_mut();buffer.Lock(&mut ptr,None,None).map_err(|e|e.to_string())?;
        if ptr.is_null(){let _=buffer.Unlock();return Err("Native media buffer is null".into());}
        std::ptr::copy_nonoverlapping(bytes.as_ptr(),ptr,bytes.len());buffer.Unlock().map_err(|e|e.to_string())?;
        buffer.SetCurrentLength(bytes.len() as u32).map_err(|e|e.to_string())?;
        let sample=MFCreateSample().map_err(|e|e.to_string())?;sample.AddBuffer(&buffer).map_err(|e|e.to_string())?;Ok(sample)
    }
}

/// Native PCM decoding at the source's own rate. Resampling is explicit and
/// incremental; neither Media Foundation nor the sink writer is assumed to resample.
struct AudioReader {
    reader:IMFSourceReader,rate:u32,channels:usize,buffer:Vec<i16>,start:f64,ended:bool,
}
impl AudioReader {
    fn new(source:&super::stream::AudioSource)->Result<Option<Self>,String>{
        Self::at_position(source,source.source_in)
    }
    fn at_position(source:&super::stream::AudioSource,position:f64)->Result<Option<Self>,String>{
        let reader=open_reader(Path::new(&source.path))?;
        unsafe{
            if let Err(error)=reader.GetNativeMediaType(MF_SOURCE_READER_FIRST_AUDIO_STREAM.0 as u32,0){
                if !source.required && (error.code()==MF_E_INVALIDSTREAMNUMBER||error.code()==MF_E_NO_MORE_TYPES){return Ok(None);}
                return Err(media_error("Audio source has no decodable audio stream",error));
            }
            reader.SetStreamSelection(MF_SOURCE_READER_ALL_STREAMS.0 as u32,false).map_err(|e|e.to_string())?;
            reader.SetStreamSelection(MF_SOURCE_READER_FIRST_AUDIO_STREAM.0 as u32,true).map_err(|e|e.to_string())?;
            let output=MFCreateMediaType().map_err(|e|e.to_string())?;
            output.SetGUID(&MF_MT_MAJOR_TYPE,&MFMediaType_Audio).map_err(|e|e.to_string())?;
            output.SetGUID(&MF_MT_SUBTYPE,&MFAudioFormat_PCM).map_err(|e|e.to_string())?;
            output.SetUINT32(&MF_MT_AUDIO_BITS_PER_SAMPLE,16).map_err(|e|e.to_string())?;
            reader.SetCurrentMediaType(MF_SOURCE_READER_FIRST_AUDIO_STREAM.0 as u32,None,&output)
                .map_err(|e|media_error("Cannot decode this source to PCM audio",e))?;
            let actual=reader.GetCurrentMediaType(MF_SOURCE_READER_FIRST_AUDIO_STREAM.0 as u32).map_err(|e|e.to_string())?;
            let rate=actual.GetUINT32(&MF_MT_AUDIO_SAMPLES_PER_SECOND).map_err(|e|e.to_string())?;
            let channels=actual.GetUINT32(&MF_MT_AUDIO_NUM_CHANNELS).map_err(|e|e.to_string())? as usize;
            let bits=actual.GetUINT32(&MF_MT_AUDIO_BITS_PER_SAMPLE).map_err(|e|e.to_string())?;
            if rate<8000||rate>384000||channels==0||channels>8||bits!=16{return Err("Unsupported decoded PCM format".into());}
            if position>0. {
                let position=PROPVARIANT::from((position*10_000_000.) as i64);
                reader.SetCurrentPosition(&GUID::zeroed(),&position).map_err(|e|media_error("Cannot seek the source audio",e))?;
            }
            Ok(Some(Self{reader,rate,channels,buffer:vec![],start:0.,ended:false}))
        }
    }
    fn next(&mut self)->Result<bool,String>{
        if self.ended{return Ok(false);}
        for _ in 0..128 {
            let mut flags=0u32;let mut sample=None;let mut timestamp=0i64;
            unsafe{self.reader.ReadSample(MF_SOURCE_READER_FIRST_AUDIO_STREAM.0 as u32,0,None,Some(&mut flags),Some(&mut timestamp),Some(&mut sample))}
                .map_err(|e|media_error("Native audio decode failed",e))?;
            if flags&MF_SOURCE_READERF_CURRENTMEDIATYPECHANGED.0 as u32!=0{return Err("Audio format changed in the middle of the source".into());}
            self.ended=flags&MF_SOURCE_READERF_ENDOFSTREAM.0 as u32!=0;
            if let Some(sample)=sample {
                let buffer=unsafe{sample.ConvertToContiguousBuffer()}.map_err(|e|e.to_string())?;
                let len=unsafe{buffer.GetCurrentLength()}.map_err(|e|e.to_string())? as usize;
                if len>20_000_000||len%(self.channels*2)!=0{return Err("Invalid PCM decoder block length".into());}
                let mut ptr=std::ptr::null_mut();unsafe{buffer.Lock(&mut ptr,None,None)}.map_err(|e|e.to_string())?;
                if ptr.is_null(){let _=unsafe{buffer.Unlock()};return Err("Null PCM decoder block".into());}
                let bytes=unsafe{std::slice::from_raw_parts(ptr,len)};
                self.buffer=bytes.chunks_exact(2).map(|v|i16::from_le_bytes([v[0],v[1]])).collect();
                let _=unsafe{buffer.Unlock()};self.start=timestamp as f64/10_000_000.;
                if !self.buffer.is_empty(){return Ok(true);}
            }
            if self.ended{return Ok(false);}
        }
        Err("Audio decoder produced too many empty samples".into())
    }
    fn stereo(&self,index:usize)->[f32;2]{
        let first=index*self.channels;let sample=|ch:usize|self.buffer.get(first+ch).copied().unwrap_or(0) as f32/32768.;
        if self.channels==1{return [sample(0),sample(0)];}
        let (mut left,mut right)=(sample(0),sample(1));
        if self.channels>2{left+=sample(2)*0.70710677;right+=sample(2)*0.70710677;}
        if self.channels>3{left+=sample(3)*0.5;right+=sample(3)*0.5;}
        if self.channels>4{left+=sample(4)*0.70710677;}
        if self.channels>5{right+=sample(5)*0.70710677;}
        if self.channels>6{left+=sample(6)*0.5;}
        if self.channels>7{right+=sample(7)*0.5;}
        [left,right]
    }
    fn at(&mut self,time:f64)->Result<[f32;2],String>{
        loop {
            let frames=self.buffer.len()/self.channels;
            if frames>0&&time<self.start+frames as f64/self.rate as f64{break;}
            if !self.next()?{return Ok([0.,0.]);}
        }
        if time<self.start{return Ok([0.,0.]);}
        let index=(time-self.start)*self.rate as f64;let base=index.floor() as usize;
        let a=self.stereo(base);let b=self.stereo((base+1).min(self.buffer.len()/self.channels-1));let f=(index-base as f64) as f32;
        Ok([a[0]+(b[0]-a[0])*f,a[1]+(b[1]-a[1])*f])
    }
}
/// Read one PCM block at a time. The envelope and beat detector have fixed
/// memory use even for an hours-long recording.
pub(super) fn analyze_audio(path: &Path, source_in: f64, duration: f64) -> Result<super::AudioAnalysis, String> {
    let _runtime = MfRuntime::new()?;
    let source = super::AudioSource {
        path: path.to_string_lossy().into_owned(), source_in, duration, ..Default::default()
    };
    let Some(mut reader) = AudioReader::new(&source)? else {
        return Ok(super::AudioAnalysis { has_audio: false, waveform: vec![], beats: vec![] });
    };
    let stride = (reader.rate / 8000).max(1) as usize;
    let step = stride as f64 / f64::from(reader.rate);
    let mut waveform = vec![0_f32; 1024];
    let smoothing=1.-(-2.*std::f64::consts::PI*190.*step).exp();
    let mut beats = Vec::new();
    let mut low = 0_f64;
    let mut sum = 0_f64;
    let mut count = 0;
    let mut bucket = 0_u64;
    let mut previous = 0_f64;
    let mut floor = 0_f64;
    let mut last_beat = -1_f64;
    let mut decoded = false;
    'decode: while reader.next()? {
        for index in (0..reader.buffer.len() / reader.channels).step_by(stride) {
            let local = reader.start + index as f64 / f64::from(reader.rate) - source_in;
            if local < 0. { continue; }
            if local >= duration { break 'decode; }
            decoded = true;
            let peak = reader.buffer[index*reader.channels..(index+1)*reader.channels].iter()
                .map(|sample| f32::from(*sample).abs() / 32768.).fold(0., f32::max);
            let bin = ((local / duration * waveform.len() as f64) as usize).min(waveform.len()-1);
            waveform[bin] = waveform[bin].max(peak);
            let band = (local * 50.) as u64;
            if band != bucket && count > 0 {
                let energy = (sum / f64::from(count)).sqrt();
                let onset = (energy - previous).max(0.);
                let at = bucket as f64 / 50.;
                if onset > (floor * 2.7).max(0.012) && energy > 0.024 && at - last_beat >= 0.18 && beats.len() < 8192 {
                    beats.push(source_in + at);
                    last_beat = at;
                }
                floor = floor * 0.94 + onset * 0.06;
                previous = energy;
                sum = 0.;
                count = 0;
            }
            bucket = band;
            let sample = f64::from(reader.buffer[index * reader.channels]) / 32768.;
            low += (sample-low)*smoothing;
            sum += low * low * 0.75 + f64::from(peak).powi(2) * 0.25;
            count += 1;
        }
    }
    Ok(super::AudioAnalysis { has_audio: decoded, waveform: if decoded { waveform } else { vec![] }, beats })
}

#[derive(Clone,Default)]
struct VoiceState { low:[f32;2], band:[f32;2], envelope:[f32;2], phase:f32 }

impl VoiceState {
    fn sample(&mut self,clip:&super::stream::AudioSource,mut input:[f32;2],local:f64)->[f32;2] {
        use super::stream::{ChannelMode,VoiceMode};
        input=match clip.channel_mode {
            ChannelMode::Stereo=>input,ChannelMode::Left=>[input[0];2],ChannelMode::Right=>[input[1];2],
            ChannelMode::Mono=>[(input[0]+input[1])*0.5;2],
        };
        let Some(voice)=&clip.voice else { return input; };
        // Fixed 48 kHz export clock. The preview worklet derives these same coefficients at its sample rate.
        const HIGH_PASS:f32=0.0435315;
        const LOW_PASS:f32=0.329148;
        const WARMTH:f32=0.209919;
        const RELEASE:f32=0.99953714;
        let mix=clip.voice_mix_at(local) as f32;
        for (channel,sample) in input.iter_mut().enumerate() {
            let dry=*sample;
            let wet=match voice.mode {
                VoiceMode::Radio=>{
                    self.low[channel]+=(dry-self.low[channel])*HIGH_PASS;
                    self.band[channel]+=(dry-self.low[channel]-self.band[channel])*LOW_PASS;
                    (self.band[channel]*2.5).tanh()*0.82
                }
                VoiceMode::Warm=>{
                    self.low[channel]+=(dry-self.low[channel])*WARMTH;
                    ((dry*0.56+self.low[channel]*0.74)*1.32).tanh()*0.9
                }
                VoiceMode::Robot=>dry*(0.17+0.83*self.phase.sin()),
                VoiceMode::Cleanup=>{
                    self.envelope[channel]=dry.abs().max(self.envelope[channel]*RELEASE);
                    dry*(self.envelope[channel]/0.037).min(1.).powi(2)
                }
            };
            *sample=dry+(wet-dry)*mix;
        }
        if matches!(voice.mode,VoiceMode::Robot){self.phase=(self.phase+std::f32::consts::TAU*42./48000.)%std::f32::consts::TAU;}
        input
    }
}

struct MixedAudioBus {
    processor:super::audio_dynamics::TrackDynamics,
    parent:Option<usize>,
    track_id:Option<String>,
    input_end:u64,
    processed_until:u64,
}

struct AudioMixer {
    clips:Vec<super::stream::AudioSource>, readers:Vec<Option<AudioReader>>, absent:Vec<bool>,
    cursor:usize, active:Vec<usize>,voice_states:Vec<VoiceState>,
    buses:Vec<MixedAudioBus>, routes:Vec<Vec<usize>>,
    stretch:Vec<Option<super::time_stretch::TimeStretch>>,
    accents:HashMap<usize,(AudioReader,super::time_stretch::GameplayAccents)>,
}
fn add_stereo(to:&mut [[f32;2]],from:&[[f32;2]]){
    for (target,source) in to.iter_mut().zip(from){
        target[0]+=source[0];target[1]+=source[1];
    }
}
impl AudioMixer {
    fn new(clips:&[super::stream::AudioSource])->Self{
        let mut ordered=clips.to_vec();
        ordered.sort_by(|a,b|a.start.total_cmp(&b.start));
        let mut buses=Vec::new();
        let mut indices=std::collections::HashMap::<&str,usize>::new();
        let mut routes=Vec::with_capacity(clips.len());
        // Register parents first, so the render pass can finish inner buses
        // before processing their already-summed parent.
        for clip in &ordered {
            let mut parent=None;
            let mut route=Vec::with_capacity(clip.buses.len());
            for bus in clip.buses.iter().rev(){
                let index=*indices.entry(&bus.id).or_insert_with(||{
                    let index=buses.len();
                    buses.push(MixedAudioBus{processor:super::audio_dynamics::TrackDynamics::new(&bus.dynamics),
                        parent,track_id:clip.track_id.clone(),input_end:0,processed_until:0});
                    index
                });
                route.push(index);parent=Some(index);
            }
            route.reverse();routes.push(route);
        }
        Self{clips:ordered,readers:(0..clips.len()).map(|_|None).collect(),absent:vec![false;clips.len()],cursor:0,active:vec![],
            voice_states:vec![VoiceState::default();clips.len()],buses,routes,stretch:(0..clips.len()).map(|_|None).collect(),
            accents:HashMap::new()}
    }
    fn block(&mut self,first:u64,last:u64)->Result<Vec<u8>,String>{
        self.render_block(first,last,false).map(|(pcm,_)|pcm)
    }
    fn render_block(&mut self,first:u64,last:u64,meter:bool)->Result<(Vec<u8>,std::collections::HashMap<String,f32>),String>{
        let mut mixed=vec![[0f32;2];(last-first) as usize];
        let frames=mixed.len();
        let mut tracks=std::collections::HashMap::<&str,Vec<[f32;2]>>::new();
        let mut bus_samples=std::collections::HashMap::<usize,Vec<[f32;2]>>::new();
        for (index,bus) in self.buses.iter().enumerate(){
            if bus.input_end>0 && first<bus.input_end+12000 {
                bus_samples.insert(index,vec![[0.;2];frames]);
            }
        }
        let start=first as f64/48000.;
        let end=last as f64/48000.;
        self.active.retain(|&index|{
            let clip=&self.clips[index];
            let keep=clip.start+clip.duration>start && !self.absent[index];
            if !keep { self.readers[index]=None; self.stretch[index]=None; self.accents.remove(&index); }
            keep
        });
        while self.cursor<self.clips.len() && self.clips[self.cursor].start<end {
            let clip=&self.clips[self.cursor];
            if clip.volume>0. && clip.start+clip.duration>start { self.active.push(self.cursor); }
            self.cursor+=1;
        }
        for &index in &self.active {
            let clip=&self.clips[index];
            let clip_sample=(clip.start*48000.).ceil() as u64;
            let source_range=((clip.source_in*48000.).ceil() as u64,(clip.position_at(clip.duration)*48000.).ceil() as u64);
            let stretch=clip.maintain_pitch&&!clip.source_map.is_empty();
            let gameplay=stretch&&clip.gameplay_accents;
            if self.readers[index].is_none(){
                let local=(start-clip.start).max(0.);
                let position=if gameplay {clip.position_at((local-0.05).max(0.))}
                    else if stretch {clip.source_in.max(clip.position_at((local-0.015).max(0.))-0.036)} else {clip.position_at(local)};
                self.readers[index]=AudioReader::at_position(clip,position)?;
                if self.readers[index].is_none(){self.absent[index]=true;continue;}
                if gameplay{
                    let scanner=AudioReader::at_position(clip,position)?.ok_or("Gameplay audio analysis could not open the source")?;
                    self.accents.insert(index,(scanner,Default::default()));
                }
                self.voice_states[index].phase=(local*42.).fract() as f32*std::f32::consts::TAU;
            }
            let reader=self.readers[index].as_mut().unwrap();
            let mut pitch=(stretch&&!gameplay).then(||self.stretch[index].get_or_insert_with(Default::default));
            let mut accent=self.accents.get_mut(&index);
            let position=|frame|(clip.position_at((clip_sample+frame) as f64/48000.-clip.start)*48000.).round() as u64;
            let offset_start=clip_sample.saturating_sub(first) as usize;
            let offset_end=(((clip.start+clip.duration)*48000.).ceil() as u64).saturating_sub(first).min(last-first) as usize;
            let route=&self.routes[index];
            let track=clip.track_id.as_deref().filter(|_|meter&&route.is_empty());
            let mut track_mix=track.map(|id|tracks.entry(id).or_insert_with(||vec![[0.;2];frames]));
            for &bus in route {
                self.buses[bus].input_end=self.buses[bus].input_end.max(first+offset_end as u64);
            }
            let destination=match route.first(){
                Some(&bus)=>bus_samples.entry(bus).or_insert_with(||vec![[0.;2];frames]),
                None=>&mut mixed,
            };
            for (offset,stereo) in destination.iter_mut().enumerate().take(offset_end).skip(offset_start){
                let t=(first+offset as u64) as f64/48000.;let local=t-clip.start;
                let gain=clip.gain_at(local) as f32;
                let input=if let Some((scanner,dsp))=accent.as_deref_mut(){
                    dsp.sample(first+offset as u64-clip_sample,source_range,position,
                        |at|scanner.at(at as f64/48000.),|at|reader.at(at as f64/48000.))?
                }else if let Some(pitch)=pitch.as_mut(){
                    pitch.sample(first+offset as u64-clip_sample,source_range,position,|at|reader.at(at as f64/48000.))?
                }else{reader.at(clip.position_at(local))?};
                let mut sample=self.voice_states[index].sample(clip,input,local);
                let pan=clip.pan_at(local) as f32;
                if pan!=0. {
                    let angle=(if pan<0.{pan+1.}else{pan})*std::f32::consts::FRAC_PI_2;
                    let (sin,cos)=angle.sin_cos();
                    if pan<0.{sample=[sample[0]+sample[1]*cos,sample[1]*sin];}
                    else{sample=[sample[0]*cos,sample[1]+sample[0]*sin];}
                }
                for channel in 0..2 {
                    let value=sample[channel]*gain;
                    stereo[channel]+=value;
                    if let Some(ref mut track)=track_mix {track[offset][channel]+=value;}
                }
            }
        }
        for (index,bus) in self.buses.iter_mut().enumerate().rev(){
            let Some(mut samples)=bus_samples.remove(&index) else {continue;};
            if first>bus.processed_until {bus.processor.advance_silence(first-bus.processed_until);}
            bus.processor.process(&mut samples);
            bus.processed_until=last;
            if let Some(parent)=bus.parent{
                add_stereo(bus_samples.entry(parent).or_insert_with(||vec![[0.;2];frames]),&samples);
            }else{
                add_stereo(&mut mixed,&samples);
                if let Some(track)=bus.track_id.as_deref().filter(|_|meter){
                    add_stereo(tracks.entry(track).or_insert_with(||vec![[0.;2];frames]),&samples);
                }
            }
        }
        let mut bytes=Vec::with_capacity(mixed.len()*4);
        for frame in mixed{for value in frame{bytes.extend_from_slice(&((value.clamp(-1.,1.)*32767.).round() as i16).to_le_bytes());}}
        let peaks=tracks.into_iter().map(|(id,frames)|(id.to_owned(),frames.iter().flatten().fold(0f32,|peak,value|peak.max(value.abs())))).collect();
        Ok((bytes,peaks))
    }
}

pub(super) struct PreviewMixer {
    mixer:AudioMixer,
    next:Option<u64>,
    _runtime:MfRuntime,
}
impl PreviewMixer {
    pub(super) fn new(sources:&[super::AudioSource])->Result<Self,String>{
        let runtime=MfRuntime::new()?;
        Ok(Self{mixer:AudioMixer::new(sources),next:None,_runtime:runtime})
    }
    pub(super) fn read(&mut self,first:u64,count:u32)->Result<Vec<u8>,String>{
        if self.next.take()!=Some(first) {
            self.mixer=AudioMixer::new(&self.mixer.clips);
            let warm=first.saturating_sub(if self.mixer.buses.is_empty(){4800}else{14400});
            if warm<first {self.mixer.block(warm,first)?;}
        }
        let last=first+u64::from(count);
        let mut samples=Vec::with_capacity(count as usize*4);
        let mut peaks=Vec::new();
        let mut at=first;
        while at<last{
            let end=(at+2400).min(last);
            let (pcm,levels)=self.mixer.render_block(at,end,true)?;
            samples.extend(pcm);
            peaks.push(levels);
            at=end;
        }
        self.next=Some(last);
        let header=serde_json::to_vec(&peaks).map_err(|error|error.to_string())?;
        let padding=(4-header.len()%4)%4;
        let mut result=Vec::with_capacity(4+header.len()+padding+samples.len());
        result.extend_from_slice(&(header.len() as u32).to_le_bytes());
        result.extend(header);
        result.resize(result.len()+padding,0);
        result.extend(samples);
        Ok(result)
    }
}

/// Stream the timeline's real mixed audio into 16 kHz mono PCM for local speech
/// recognition. Three 48 kHz stereo samples are low-pass averaged per output
/// sample; RAM stays bounded regardless of timeline duration.
pub(super) fn caption_audio(path:&Path,audio:&[super::AudioSource],duration:f64,cancelled:&std::sync::atomic::AtomicBool,progress:impl Fn(f64))->Result<(),String>{
    use std::{io::Write,sync::atomic::Ordering};
    let _runtime=MfRuntime::new()?;let mut mixer=AudioMixer::new(audio);
    let samples=(duration*16000.).ceil() as u32;let bytes=samples.checked_mul(2).ok_or("Caption audio is too long")?;
    let mut file=std::fs::File::create(path).map_err(|e|e.to_string())?;
    file.write_all(b"RIFF").and_then(|_|file.write_all(&(36+bytes).to_le_bytes())).and_then(|_|file.write_all(b"WAVEfmt "))
        .and_then(|_|file.write_all(&16u32.to_le_bytes())).and_then(|_|file.write_all(&1u16.to_le_bytes()))
        .and_then(|_|file.write_all(&1u16.to_le_bytes())).and_then(|_|file.write_all(&16000u32.to_le_bytes()))
        .and_then(|_|file.write_all(&32000u32.to_le_bytes())).and_then(|_|file.write_all(&2u16.to_le_bytes()))
        .and_then(|_|file.write_all(&16u16.to_le_bytes())).and_then(|_|file.write_all(b"data"))
        .and_then(|_|file.write_all(&bytes.to_le_bytes())).map_err(|e|e.to_string())?;
    let total=u64::from(samples)*3;let mut first=0;let mut energy=0f64;
    while first<total{
        if cancelled.load(Ordering::Relaxed){return Err("Caption creation cancelled".into());}
        let last=(first+14400).min(total);let pcm=mixer.block(first,last)?;let mut mono=Vec::with_capacity(pcm.len()/6);
        for group in pcm.chunks_exact(12){
            let sum:i32=group.chunks_exact(2).map(|v|i32::from(i16::from_le_bytes([v[0],v[1]]))).sum();
            let sample=(sum/6) as i16;energy+=f64::from(sample).powi(2);mono.extend_from_slice(&sample.to_le_bytes());
        }
        file.write_all(&mono).map_err(|e|e.to_string())?;first=last;
        if first%48000<14400{progress(first as f64/total as f64);}
    }
    file.sync_all().map_err(|e|e.to_string())?;
    if (energy/f64::from(samples)).sqrt()<2.{return Err("The audible timeline contains only silence".into());}Ok(())
}

pub(super) fn mix_wav(path:&Path,audio:&[super::AudioSource],duration:f64,cancelled:&std::sync::atomic::AtomicBool)->Result<(),String>{
    use std::{io::Write,sync::atomic::Ordering};
    let _runtime=MfRuntime::new()?;
    let mut mixer=AudioMixer::new(audio);
    let samples=(duration*48000.).ceil() as u64;
    let bytes=u32::try_from(samples*4).map_err(|_|"WAV duration exceeds the RIFF limit")?;
    let mut file=std::fs::OpenOptions::new().write(true).create_new(true).open(path).map_err(|e|e.to_string())?;
    let mut header=b"RIFF".to_vec();
    header.extend_from_slice(&(36+bytes).to_le_bytes());
    header.extend_from_slice(b"WAVEfmt ");
    header.extend_from_slice(&16u32.to_le_bytes());
    header.extend_from_slice(&1u16.to_le_bytes());
    header.extend_from_slice(&2u16.to_le_bytes());
    header.extend_from_slice(&48000u32.to_le_bytes());
    header.extend_from_slice(&192000u32.to_le_bytes());
    header.extend_from_slice(&4u16.to_le_bytes());
    header.extend_from_slice(&16u16.to_le_bytes());
    header.extend_from_slice(b"data");
    header.extend_from_slice(&bytes.to_le_bytes());
    file.write_all(&header).map_err(|e|e.to_string())?;
    let mut first=0;
    while first<samples{
        if cancelled.load(Ordering::Relaxed){return Err("Export cancelled".into());}
        let last=(first+48000).min(samples);
        file.write_all(&mixer.block(first,last)?).map_err(|e|e.to_string())?;
        first=last;
    }
    file.sync_all().map_err(|e|e.to_string())
}

/// Audio decoding, automation and voice processing run ahead on their own
/// Media Foundation MTA thread. This removes the PCM mixer from the video
/// encoder's critical path while keeping a bounded six-frame queue.
/// The sink writer remains on its original thread and writes audio in order.
struct AudioLookahead {
    frames:Option<std::sync::mpsc::Receiver<Result<(u32,Vec<u8>),String>>>,
    stop:std::sync::Arc<std::sync::atomic::AtomicBool>,
    worker:Option<std::thread::JoinHandle<()>>,
}
impl AudioLookahead {
    fn start(sources:Vec<super::stream::AudioSource>,count:u32,fps:u32,
        cancelled:std::sync::Arc<std::sync::atomic::AtomicBool>)->Self {
        use std::sync::{mpsc,atomic::{AtomicBool,Ordering}};
        let (tx,rx)=mpsc::sync_channel(6);
        let stop=std::sync::Arc::new(AtomicBool::new(false));
        let quitting=stop.clone();
        let worker=std::thread::spawn(move||{
            let process=(||{
                // COM media readers are created and destroyed on this thread.
                let _runtime=MfRuntime::new()?;
                let mut mixer=AudioMixer::new(&sources);
                for index in 0..count {
                    if quitting.load(Ordering::Relaxed)||cancelled.load(Ordering::Relaxed){return Ok(());}
                    let first=u64::from(index)*48000/u64::from(fps);
                    let last=u64::from(index+1)*48000/u64::from(fps);
                    let pcm=mixer.block(first,last)?;
                    if tx.send(Ok((index,pcm))).is_err(){return Ok(());}
                }
                Ok::<(),String>(())
            })();
            if let Err(err)=process {let _=tx.send(Err(err));}
        });
        Self{frames:Some(rx),stop,worker:Some(worker)}
    }
    fn take(&self,index:u32)->Result<Vec<u8>,String>{
        let (actual,pcm)=self.frames.as_ref().ok_or("Audio worker has stopped")?
            .recv_timeout(std::time::Duration::from_secs(120))
            .map_err(|_|"Native audio preparation failed or timed out")??;
        if actual!=index{return Err("Prepared audio became misaligned with video frames".into());}
        Ok(pcm)
    }
}
impl Drop for AudioLookahead {
    fn drop(&mut self){
        use std::sync::atomic::Ordering;
        self.stop.store(true,Ordering::Relaxed);
        // Disconnect bounded sender before joining, otherwise a worker that
        // filled its six-frame queue could wait forever on send().
        drop(self.frames.take());
        if let Some(worker)=self.worker.take(){let _=worker.join();}
    }
}

fn available_audio(sources:&[super::stream::AudioSource])->Result<Vec<super::stream::AudioSource>,String>{
    let mut audio=Vec::new();
    for source in sources {
        let reader=open_reader(Path::new(&source.path))?;
        match unsafe{reader.GetNativeMediaType(MF_SOURCE_READER_FIRST_AUDIO_STREAM.0 as u32,0)} {
            Ok(_)=>audio.push(source.clone()),
            Err(e) if !source.required&&(e.code()==MF_E_INVALIDSTREAMNUMBER||e.code()==MF_E_NO_MORE_TYPES)=>{},
            Err(e)=>return Err(media_error("Audio source is unavailable",e)),
        }
    }
    Ok(audio)
}

/// Render into allocator-owned NV12 samples. The sink keeps a reference to
/// each sample until the hardware can safely reuse its texture. The bounded
/// allocator provides backpressure even with real-time throttling disabled.
pub(super) fn surface_export<T>(destination:&Path,config:&super::stream::StreamConfig,
    device:&super::gpu_decode::D3dDecodeDevice,
    cancelled:std::sync::Arc<std::sync::atomic::AtomicBool>,
    mut render:impl FnMut(u32,&IMFSample)->Result<T,String>,
    mut accepted:impl FnMut(u32,T,super::stream::NativeFrameStages),
)->Result<ExportReport,String>{
    use std::sync::atomic::Ordering::Relaxed;
    use std::time::Duration;
    use windows::Win32::Graphics::Direct3D11::{D3D11_BIND_RENDER_TARGET,D3D11_USAGE_DEFAULT};
    let started=Instant::now();
    let nonce=SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos();
    let temporary=destination.with_file_name(format!(".huelith-surface-{nonce}.mp4"));
    let result=(||{
        let audio=available_audio(&config.audio)?;
        let audio_included=!audio.is_empty();
        let allocator=unsafe{
            let mut raw=std::ptr::null_mut();
            MFCreateVideoSampleAllocatorEx(&IMFVideoSampleAllocatorEx::IID,&mut raw).map_err(|e|e.to_string())?;
            if raw.is_null(){return Err("D3D11 sample allocator is unavailable".into());}
            let allocator=IMFVideoSampleAllocatorEx::from_raw(raw);
            allocator.SetDirectXManager(&device.manager).map_err(|e|e.to_string())?;
            let mut attributes=None;
            MFCreateAttributes(&mut attributes,2).map_err(|e|e.to_string())?;
            let attributes=attributes.ok_or("D3D11 allocator attributes unavailable")?;
            attributes.SetUINT32(&MF_SA_D3D11_USAGE,D3D11_USAGE_DEFAULT.0 as u32).map_err(|e|e.to_string())?;
            attributes.SetUINT32(&MF_SA_D3D11_BINDFLAGS,D3D11_BIND_RENDER_TARGET.0 as u32).map_err(|e|e.to_string())?;
            let format=MFCreateMediaType().map_err(|e|e.to_string())?;
            format.SetGUID(&MF_MT_MAJOR_TYPE,&MFMediaType_Video).map_err(|e|e.to_string())?;
            format.SetGUID(&MF_MT_SUBTYPE,&MFVideoFormat_NV12).map_err(|e|e.to_string())?;
            format.SetUINT64(&MF_MT_FRAME_SIZE,packed_pair(config.width,config.height)).map_err(|e|e.to_string())?;
            format.SetUINT64(&MF_MT_FRAME_RATE,packed_pair(config.fps,1)).map_err(|e|e.to_string())?;
            format.SetUINT32(&MF_MT_INTERLACE_MODE,2).map_err(|e|e.to_string())?;
            set_rec709(&format)?;
            allocator.InitializeSampleAllocatorEx(4,16,&attributes,&format).map_err(|e|format!("D3D11 NV12 pool: {e}"))?;
            allocator
        };
        let encoder=Encoder::new_av_on(&temporary,config.width,config.height,config.fps,audio_included,
            config.bitrate,config.codec,EncoderInputPreference::Nv12,Some(&device.manager))?;
        let pcm=audio_included.then(||AudioLookahead::start(audio,config.frame_count,config.fps,cancelled.clone()));
        for index in 0..config.frame_count{
            let frame_started=Instant::now();
            let sample=loop {
                if cancelled.load(Relaxed){return Err("Native export cancelled".into());}
                match unsafe{allocator.AllocateSample()} {
                    Ok(sample)=>break sample,
                    Err(e) if e.code()==MF_E_SAMPLEALLOCATOR_EMPTY&&frame_started.elapsed()<Duration::from_secs(8)=>
                        std::thread::sleep(Duration::from_micros(200)),
                    Err(e)=>return Err(format!("D3D11 encoder did not release a sample: {e}")),
                }
            };
            let buffer_ms=frame_started.elapsed().as_secs_f64()*1000.;
            let timings=render(index,&sample)?;
            let submitted=Instant::now();
            let ticks=i64::from(index)*10_000_000/i64::from(config.fps);
            let next=(i64::from(index)+1)*10_000_000/i64::from(config.fps);
            unsafe {
                let buffer=sample.GetBufferByIndex(0).map_err(|e|e.to_string())?;
                buffer.SetCurrentLength(config.width*config.height*3/2).map_err(|e|e.to_string())?;
                sample.SetSampleTime(ticks).map_err(|e|e.to_string())?;
                sample.SetSampleDuration(next-ticks).map_err(|e|e.to_string())?;
                encoder.writer.WriteSample(encoder.stream,&sample).map_err(|e|media_error("DXGI video encoding failed",e))?;
            }
            let submit_ms=submitted.elapsed().as_secs_f64()*1000.;
            let audio_started=Instant::now();
            if let Some(pcm)=&pcm {
                encoder.write_pcm(&pcm.take(index)?,u64::from(index)*48000/u64::from(config.fps))?;
            }
            accepted(index,timings,super::stream::NativeFrameStages{buffer_ms,submit_ms,
                audio_ms:audio_started.elapsed().as_secs_f64()*1000.,native_total_ms:frame_started.elapsed().as_secs_f64()*1000.,
                input_format:Some("NV12/DXGI"),..Default::default()});
        }
        if cancelled.load(Relaxed){return Err("Native export cancelled".into());}
        encoder.finish()?;
        drop(encoder);
        if cancelled.load(Relaxed){return Err("Native export cancelled".into());}
        let output_bytes=std::fs::metadata(&temporary).map_err(|e|e.to_string())?.len();
        if output_bytes==0{return Err("Encoder wrote an empty MP4".into());}
        publish_mp4(&temporary,destination)?;
        Ok(ExportReport{output_path:destination.to_string_lossy().into_owned(),frames_written:config.frame_count,
            width:config.width,height:config.height,fps:config.fps,elapsed_ms:started.elapsed().as_millis(),
            backend:"D3D11 surface export + Media Foundation",audio_included,output_bytes:Some(output_bytes)})
    })();
    if result.is_err(){let _=std::fs::remove_file(temporary);}
    result
}

pub(super) fn stream_export(
    destination:&Path,config:&super::stream::StreamConfig,
    receiver:std::sync::mpsc::Receiver<super::stream::ExportPacket>,
    cancelled:std::sync::Arc<std::sync::atomic::AtomicBool>,ready:std::sync::mpsc::Sender<Result<(),String>>,
){
    use super::stream::ExportPacket;
    use std::sync::atomic::Ordering;
    let since=Instant::now();let nonce=SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos();
    let temporary=destination.with_file_name(format!(".huelith-stream-{nonce}.mp4"));
    let initialized=(||{
        let runtime=MfRuntime::new()?;
        let audio=available_audio(&config.audio)?;
        let encoder=Encoder::new_av(&temporary,config.width,config.height,config.fps,!audio.is_empty(),config.bitrate,config.codec,config.encoder_input)?;
        Ok::<_,String>((runtime,encoder,audio))
    })();
    let (runtime,encoder,audio)=match initialized{Ok(pair)=>pair,Err(e)=>{let _=ready.send(Err(e));let _=std::fs::remove_file(&temporary);return;}};
    // Runtime must be dropped after every COM interface on this thread.
    let _runtime=runtime;
    if ready.send(Ok(())).is_err(){drop(encoder);let _=std::fs::remove_file(&temporary);return;}
    let audio_included=!audio.is_empty();
    let audio_lookahead=audio_included.then(||AudioLookahead::start(audio,config.frame_count,config.fps,cancelled.clone()));
    let mut count=0u32;
    // Retain the last accepted frame. A repeated frame is still encoded with
    // its own timestamp and synchronized audio, without an 8 MiB IPC transfer.
    let mut previous_rgba:Option<Vec<u8>>=None;
    let mut last_packet=Instant::now();
    loop {
        if cancelled.load(Ordering::Relaxed){break;}
        let packet=match receiver.recv_timeout(std::time::Duration::from_secs(30)){
            Ok(packet)=>packet,Err(std::sync::mpsc::RecvTimeoutError::Timeout)=>{if last_packet.elapsed().as_secs()>=300{break;}continue;},Err(_)=>break,
        };
        last_packet=Instant::now();
        match packet {
            ExportPacket::Frame{index,rgba,ack}=>{
                let result=(||{
                    if cancelled.load(Ordering::Relaxed){return Err("Export cancelled".into());}
                    if index!=count||index>=config.frame_count{return Err("Video frames arrived out of sequence".into());}
                    let mut stages=encoder.write_rgba_stages(&rgba,index)?;
                    if audio_included{
                        let audio_started=Instant::now();
                        let first=u64::from(index)*48000/u64::from(config.fps);
                        encoder.write_pcm(&audio_lookahead.as_ref().unwrap().take(index)?,first)?;
                        stages.audio_ms=audio_started.elapsed().as_secs_f64()*1000.0;
                    }
                    count+=1;previous_rgba=Some(rgba);Ok(stages)
                })();
                let failed=result.is_err();let _=ack.send(result);if failed{break;}
            }
            ExportPacket::Repeat{index,count:repeat_count,ack}=>{
                let result=(||{
                    if cancelled.load(Ordering::Relaxed){return Err("Export cancelled".into());}
                    if index!=count || repeat_count==0 || repeat_count>120
                        ||repeat_count>config.frame_count-count {
                        return Err("Repeated frames are out of sequence or exceed export duration".into());
                    }
                    let rgba=previous_rgba.as_ref().ok_or("Cannot repeat before a source frame has been encoded")?;
                    let mut accumulated=super::stream::NativeFrameStages::default();
                    for _ in 0..repeat_count {
                        if cancelled.load(Ordering::Relaxed){return Err("Export cancelled".into());}
                        let stages=encoder.write_rgba_stages(rgba,count)?;
                        accumulated.buffer_ms+=stages.buffer_ms;
                        accumulated.convert_ms+=stages.convert_ms;
                        accumulated.submit_ms+=stages.submit_ms;
                        accumulated.input_format=stages.input_format;
                        if audio_included {
                            let audio_started=Instant::now();
                            let first=u64::from(count)*48000/u64::from(config.fps);
                            encoder.write_pcm(&audio_lookahead.as_ref().unwrap().take(count)?,first)?;
                            accumulated.audio_ms+=audio_started.elapsed().as_secs_f64()*1000.;
                        }
                        count+=1;
                    }
                    Ok(accumulated)
                })();
                let failed=result.is_err();let _=ack.send(result);if failed{break;}
            }
            ExportPacket::Finish(ack)=>{
                let result=(||{
                    if cancelled.load(Ordering::Relaxed){return Err("Export cancelled".into());}
                    if count!=config.frame_count{return Err(format!("Incomplete export: received {count} of {} frames",config.frame_count));}
                    encoder.finish()?;Ok(())
                })();
                drop(audio_lookahead);drop(encoder);
                let result=result.and_then(|_|{
                    if cancelled.load(Ordering::Relaxed){return Err("Export cancelled".into());}
                    if destination.exists(){return Err("Output file already exists; refusing to overwrite".into());}
                    let output_bytes=std::fs::metadata(&temporary)
                        .map_err(|e|format!("Cannot inspect finalized MP4: {e}"))?.len();
                    if output_bytes==0{return Err("Encoder wrote an empty MP4".into());}
                    publish_mp4(&temporary,destination)?;
                    Ok(ExportReport{output_path:destination.display().to_string(),frames_written:count,width:config.width,height:config.height,fps:config.fps,
                        elapsed_ms:since.elapsed().as_millis(),backend:"Windows Media Foundation",audio_included,
                        output_bytes:Some(output_bytes)})
                });
                if result.is_err(){let _=std::fs::remove_file(&temporary);}let _=ack.send(result);return;
            }
            ExportPacket::Cancel=>break,
        }
    }
    drop(audio_lookahead);drop(encoder);let _=std::fs::remove_file(&temporary);
}

#[cfg(test)]
mod runtime_tests {
    use super::*;
    #[test]
    #[ignore = "Checks production metadata and decoding on an existing MP4"]
    fn verify_visible_size_of_saved_mp4(){
        let path=std::env::var("HUELITH_VERIFY_MP4").expect("Pass the saved MP4 path");
        let path=Path::new(&path);
        let _runtime=MfRuntime::new().unwrap();
        let reader=open_reader(path).unwrap();
        let media=native_video_type(&reader).unwrap();
        let coded=get_dimensions(&media).unwrap();
        let aperture=visible_aperture(&media,coded);
        let header=unsafe{media.GetBlobSize(&MF_MT_MPEG_SEQUENCE_HEADER)}.ok();
        let info=probe(path).unwrap();
        eprintln!("Windows coded {coded:?}; display aperture {aperture:?}; sequence header {header:?}; probe {info:?}");
        let expected=std::env::var("HUELITH_VERIFY_SIZE").unwrap_or_else(|_|"1920x1080".into());
        let [w,h]=info.display_size.unwrap_or([info.width,info.height]);
        assert_eq!(format!("{w}x{h}"),expected);
        let preview=decode_preview(path).unwrap();
        assert_eq!(preview.rgba.len(),(preview.width*preview.height*4) as usize);
    }
    /// Actual Windows Media Foundation baseline. This benchmark deliberately
    /// writes a real H.264/MP4 file and times both WriteSample and Finalize.
    /// Ignored by normal tests because hardware and encoder availability vary.
    /// It tests the native encoder ONLY, not decoding, effects or video IPC.
    #[test]
    #[ignore = "Run explicitly on Windows to measure actual native encode throughput"]
    fn native_1080p_h264_encoder_throughput() {
        let _runtime = MfRuntime::new().expect("Windows Media Foundation unavailable");
        let nonce = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let output = std::env::temp_dir().join(format!("huelith-native-1080p-benchmark-{nonce}.mp4"));
        let encoder = Encoder::new(&output, 1920, 1080, 120).expect("H.264 encoder unavailable");
        let mut frame = vec![0u8; 1920*1080*4];
        for pixel in frame.chunks_exact_mut(4) { pixel.copy_from_slice(&[42, 92, 180, 255]); }
        let begun = Instant::now();
        for index in 0u32..240 {
            frame[0] = (index % 256) as u8;
            encoder.write_rgba(&frame, index).expect("Native encoder rejected a frame");
        }
        encoder.finish().expect("Could not finalize native MP4");
        let elapsed = begun.elapsed().as_secs_f64();
        drop(encoder);
        let bytes = std::fs::metadata(&output).unwrap().len();
        let _ = std::fs::remove_file(&output);
        eprintln!("Huelith native-only 1080p H.264 at 120fps test: {:.1} export FPS / {:.2} ms-frame / {:.2} MB output; NOT the full timeline renderer",
            240.0 / elapsed, 1000.0*elapsed/240.0, bytes as f64/1_000_000.0);
        assert!(bytes > 1024, "Video output is unexpectedly small");
    }

    /// Opt-in Windows throughput comparisons for the actual Media Foundation
    /// encoder + pixel conversion path. Results are not GPU-only measurements.
    fn compare_encoder_input(codec:VideoCodec,preference:EncoderInputPreference)->Result<(f64,u64),String>{
        let _runtime=MfRuntime::new()?;
        let nonce=SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos();
        let output=std::env::temp_dir().join(format!("huelith-r19-encode-{codec:?}-{preference:?}-{nonce}.mp4"));
        let result=(||{
            let encoder=Encoder::new_av(&output,1920,1080,60,false,Some(8_000_000),codec,preference)?;
            let mut frame=vec![0u8;1920*1080*4];
            for pixel in frame.chunks_exact_mut(4){pixel.copy_from_slice(&[38,102,173,255]);}
            let begin=Instant::now();
            for index in 0..120u32{
                // A moving region avoids measuring a completely identical input.
                let sample_index=(index as usize*271)%frame.len();
                frame[sample_index]=index as u8;
                encoder.write_rgba(&frame,index)?;
            }
            encoder.finish()?;
            let seconds=begin.elapsed().as_secs_f64();drop(encoder);
            let bytes=std::fs::metadata(&output).map_err(|e|e.to_string())?.len();
            if bytes<1024{return Err("Encoder produced an unexpectedly small output".into());}
            Ok((120./seconds,bytes))
        })();
        let _=std::fs::remove_file(output);
        result
    }
    #[test]
    #[ignore = "Windows only: measure actual AVC RGB32 versus automatic NV12 negotiation"]
    fn round19_h264_1080p_encoder_input_ab_comparison(){
        let (compatible_fps,compatible_bytes)=compare_encoder_input(VideoCodec::H264,
            EncoderInputPreference::Compatible).expect("RGB32 H.264 encoder unavailable");
        let (auto_fps,auto_bytes)=compare_encoder_input(VideoCodec::H264,
            EncoderInputPreference::Auto).expect("Auto H.264 encoder unavailable");
        eprintln!("Round 19 H.264 native encode: RGB32 {:.1} fps / {:.2} MB, auto {:.1} fps / {:.2} MB; compare output fidelity too",
            compatible_fps,compatible_bytes as f64/1_000_000.,auto_fps,auto_bytes as f64/1_000_000.);
    }
    #[test]
    #[ignore = "Windows only: requires a compatible HEVC encoder and NV12 input"]
    fn round19_hevc_1080p_encoder_throughput(){
        let (fps,bytes)=compare_encoder_input(VideoCodec::Hevc,EncoderInputPreference::Nv12)
            .expect("HEVC encode unavailable; confirm Windows codec/GPU support");
        eprintln!("Round 19 HEVC native encoder: {:.1} fps / {:.2} MB, not end-to-end export FPS",fps,bytes as f64/1_000_000.);
    }

    #[test]
    #[ignore = "Uses a hardware decoder and HUELITH_GPU_TEST_VIDEO"]
    fn native_rgb_decode_surface_is_gpu_resident(){
        let path=std::env::var("HUELITH_GPU_TEST_VIDEO").unwrap();
        let _runtime=MfRuntime::new().unwrap();
        let device=super::super::gpu_decode::D3dDecodeDevice::create().unwrap();
        let mut reader=NativeFrameReader::on_device(Path::new(&path),&device).unwrap();
        let (sample,w,h)=reader.sample_at(1.).unwrap();
        let buffer=unsafe{sample.GetBufferByIndex(0)}.unwrap();
        assert!(buffer.cast::<IMFDXGIBuffer>().is_ok(),"{w} × {h} RGB32 is not a DXGI surface");
    }

    #[test]
    fn media_foundation_urls_normalize_canonical_drive_and_unc_paths(){
        for (path,expected) in [(r"\\?\E:\Media\a file.mp4",r"E:\Media\a file.mp4"),
            (r"\\?\UNC\server\share\a.wav",r"\\server\share\a.wav")]{
            let url=media_url(Path::new(path));assert_eq!(String::from_utf16(&url[..url.len()-1]).unwrap(),expected);
        }
    }
    #[test]
    fn native_mp4_roundtrip_preserves_color_orientation_and_timing() {
        let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("../output/media-qa");
        std::fs::create_dir_all(&folder).unwrap();
        let nonce = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let output = folder.join(format!("baseline-{nonce}.mp4"));
        let _runtime = MfRuntime::new().unwrap();
        let report = transactional_export(&output, 320, 180, 30, |index, pixels| {
            if index >= 60 { return Ok(false); }
            for y in 0..180 { for x in 0..320 {
                let i = (y * 320 + x) * 4;
                let color = if y < 90 { [230, 25, 35, 255] } else { [20, 45, 225, 255] };
                pixels[i..i+4].copy_from_slice(&color);
            }}
            Ok(true)
        }).unwrap();
        assert_eq!(report.frames_written, 60);
        assert!(output.metadata().unwrap().len() > 1000);
        let reader = open_reader(&output).unwrap();
        let (w,h,rate) = configure_rgb_reader(&reader).unwrap();
        assert_eq!((w,h,rate), (320,180,30));
        let frame = decode_preview(&output).unwrap();
        let top = ((20 * frame.width + 30) * 4) as usize;
        let bottom = (((frame.height-20) * frame.width + 30) * 4) as usize;
        assert!(frame.rgba[top] > 180 && frame.rgba[top+2] < 70, "top should be red: {:?}", &frame.rgba[top..top+4]);
        assert!(frame.rgba[bottom+2] > 180 && frame.rgba[bottom] < 70, "bottom should be blue: {:?}", &frame.rgba[bottom..bottom+4]);
        println!("Native Windows roundtrip: {} ({} ms)", output.display(), report.elapsed_ms);
    }

    #[test]
    fn twenty_four_fps_sources_hold_their_samples_on_a_sixty_fps_timeline(){
        let _runtime=MfRuntime::new().unwrap();
        let nonce=SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let output=std::env::temp_dir().join(format!("huelith-source-cadence-{nonce}.mp4"));
        transactional_export(&output,96,54,24,|index,pixels|{
            if index>=24{return Ok(false);}
            for pixel in pixels.chunks_exact_mut(4){pixel.copy_from_slice(&[20+index as u8*8,70,110,255]);}
            Ok(true)
        }).unwrap();
        let mut reader=NativeFrameReader::open(&output).unwrap();
        let mut previous:Option<(u32,std::sync::Arc<Vec<u8>>)>=None;
        for index in 0..60u32{
            let expected=index*24/60;
            let (pixels,w,h)=reader.frame_at(index as f64/60.).unwrap();
            assert_eq!((w,h),(96,54));
            assert!((pixels[0] as i32-(20+expected*8) as i32).abs()<=6,"Wrong source frame at output {index}");
            if let Some((prior,frame))=&previous{
                assert_eq!(std::sync::Arc::ptr_eq(frame,&pixels),*prior==expected,"Source cadence at output {index}");
            }
            previous=Some((expected,pixels));
        }
        drop(previous);drop(reader);std::fs::remove_file(output).unwrap();
    }

    fn wave(path:&Path){
        let rate=44100u32;let count=rate*3;let mut bytes=Vec::new();
        bytes.extend_from_slice(b"RIFF");bytes.extend_from_slice(&(36+count*2).to_le_bytes());bytes.extend_from_slice(b"WAVEfmt ");
        bytes.extend_from_slice(&16u32.to_le_bytes());bytes.extend_from_slice(&1u16.to_le_bytes());bytes.extend_from_slice(&1u16.to_le_bytes());
        bytes.extend_from_slice(&rate.to_le_bytes());bytes.extend_from_slice(&(rate*2).to_le_bytes());bytes.extend_from_slice(&2u16.to_le_bytes());bytes.extend_from_slice(&16u16.to_le_bytes());
        bytes.extend_from_slice(b"data");bytes.extend_from_slice(&(count*2).to_le_bytes());
        for n in 0..count {let t=n as f64/rate as f64;let sample=if (1.0..1.5).contains(&t){(t*440.*std::f64::consts::TAU).sin()*0.4}else{0.};bytes.extend_from_slice(&((sample*32767.) as i16).to_le_bytes());}
        std::fs::write(path,bytes).unwrap();
    }
    #[test]
    fn pitch_preservation_reaches_native_preview_and_wav_export(){
        let nonce=SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let input=std::env::temp_dir().join(format!("huelith-tone-{nonce}.wav"));wave(&input);
        let output=std::env::temp_dir().join(format!("huelith-retimed-{nonce}.wav"));
        let source=super::super::AudioSource{
            path:input.display().to_string(),required:true,source_in:0.8,duration:0.5,volume:1.,maintain_pitch:true,
            source_map:vec![super::super::stream::SourceKey{time:0.,source:0.8},super::super::stream::SourceKey{time:0.5,source:1.8}],
            ..Default::default()
        };
        mix_wav(&output,std::slice::from_ref(&source),0.5,&std::sync::atomic::AtomicBool::new(false)).unwrap();
        let bytes=std::fs::read(&output).unwrap();
        assert_eq!(bytes.len(),44+24_000*4);
        fn cycles(bytes:&[u8])->usize {
            let left=bytes.chunks_exact(4).map(|n|i16::from_le_bytes([n[0],n[1]])).collect::<Vec<_>>();
            left.windows(2).filter(|n|n[0]<0&&n[1]>=0).count()
        }
        let export_cycles=cycles(&bytes[44+7_200*4..44+12_000*4]);
        assert!((43..=45).contains(&export_cycles),"WAV pitch was {export_cycles} crossings per 100 ms");
        let mut preview=PreviewMixer::new(&[source]).unwrap();
        let packet=preview.read(7_200,4_800).unwrap();
        let header=u32::from_le_bytes(packet[..4].try_into().unwrap()) as usize;
        let preview_cycles=cycles(&packet[(4+header+3)&!3..]);
        assert!((43..=45).contains(&preview_cycles),"Seeked preview pitch was {preview_cycles} crossings per 100 ms");
        drop(preview);
        std::fs::remove_file(input).unwrap();
        std::fs::remove_file(output).unwrap();
    }
    #[test]
    fn preview_audio_starts_at_a_mid_clip_seek_and_keeps_pcm_windows_contiguous(){
        let folder=Path::new(env!("CARGO_MANIFEST_DIR")).join("../output/media-qa");
        std::fs::create_dir_all(&folder).unwrap();
        let nonce=SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let wav=folder.join(format!("preview-beep-{nonce}.wav"));wave(&wav);
        let source=super::super::AudioSource{path:wav.display().to_string(),required:true,duration:3.,volume:1.,
            pan:0.7,track_id:Some("audio1".into()),..Default::default()};
        let mut preview=PreviewMixer::new(&[source]).unwrap();
        fn decode(packet:&[u8])->(&[u8],Vec<i16>){
            let size=u32::from_le_bytes(packet[0..4].try_into().unwrap()) as usize;
            let start=(4+size+3)&!3;
            (&packet[4..4+size],packet[start..].chunks_exact(2).map(|sample|i16::from_le_bytes([sample[0],sample[1]])).collect())
        }
        let first=preview.read(52_800,4800).unwrap();
        let second=preview.read(57_600,4800).unwrap();
        let (levels,a)=decode(&first);
        let (_,b)=decode(&second);
        assert_eq!((a.len(),b.len()),(9600,9600));
        let peaks:Vec<std::collections::HashMap<String,f32>>=serde_json::from_slice(levels).unwrap();
        assert!(peaks.iter().all(|window|window["audio1"]>0.5));
        let left=a.iter().step_by(2).map(|n|n.unsigned_abs()).max().unwrap();
        let right=a.iter().skip(1).step_by(2).map(|n|n.unsigned_abs()).max().unwrap();
        assert!(right>left*3,"pan reaches the scheduled PCM, left {left}, right {right}");
        assert!((i32::from(a[9599])-i32::from(b[1])).abs()<3000,"a boundary must not jump or repeat the tone");
        let earlier=preview.read(4800,4800).unwrap();
        assert!(decode(&earlier).1.iter().all(|&sample|sample==0));
    }
    #[test]
    fn track_dynamics_limit_a_summed_bus_and_match_export_pcm(){
        let folder=Path::new(env!("CARGO_MANIFEST_DIR")).join("../output/media-qa");
        std::fs::create_dir_all(&folder).unwrap();
        let nonce=SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let wav=folder.join(format!("track-dynamics-{nonce}.wav"));
        wave(&wav);
        let source:super::super::AudioSource=serde_json::from_value(serde_json::json!({
            "path":wav,"sourceIn":1.0,"start":0.0,"duration":0.5,"volume":1.0,"fadeIn":0.0,"fadeOut":0.0,
            "required":true,"trackId":"dialogue","buses":[{"id":"dialogue","dynamics":{"highPassHz":75,
                "compressor":{"thresholdDb":-24,"ratio":3,"attackMs":10,"releaseMs":140,"makeupDb":6},"limiterDb":-12}}]
        })).unwrap();
        let mut sources=[source.clone(),source];
        super::super::stream::validate_audio_sources(&mut sources).unwrap();
        let mut preview=PreviewMixer::new(&sources).unwrap();
        let mut export=AudioMixer::new(&sources);
        let frame_count=24000;
        let packet=preview.read(0,frame_count).unwrap();
        let size=u32::from_le_bytes(packet[0..4].try_into().unwrap()) as usize;
        let levels:Vec<std::collections::HashMap<String,f32>>=serde_json::from_slice(&packet[4..4+size]).unwrap();
        let samples=&packet[(4+size+3)&!3..];
        assert_eq!(samples,export.block(0,u64::from(frame_count)).unwrap());
        let ceiling=10f32.powf(-12./20.);
        let peak=levels.iter().map(|block|block["dialogue"]).fold(0f32,f32::max);
        assert!((peak-ceiling).abs()<1e-5,"Processed meter should meet the summed bus ceiling: {peak}");
        let mut dry=sources;
        dry.iter_mut().for_each(|clip|clip.buses.clear());
        let dry=AudioMixer::new(&dry).block(0,u64::from(frame_count)).unwrap();
        let max=dry.chunks_exact(2).map(|sample|i16::from_le_bytes([sample[0],sample[1]]).unsigned_abs()).max().unwrap();
        assert!(max>24000,"Bypass should preserve the original louder mix: {max}");
        std::fs::remove_file(wav).unwrap();
    }
    fn streamed(config:super::super::stream::StreamConfig,cancel_at:Option<u32>)->Result<ExportReport,String>{
        use super::super::stream::ExportPacket;
        let (tx,rx)=std::sync::mpsc::sync_channel(2);let (ready_tx,ready_rx)=std::sync::mpsc::channel();
        let cancel=std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));let worker_cancel=cancel.clone();let settings=config.clone();
        let worker=std::thread::spawn(move||stream_export(Path::new(&settings.output_path),&settings,rx,worker_cancel,ready_tx));
        ready_rx.recv().unwrap()?;
        for index in 0..config.frame_count {
            if cancel_at==Some(index){cancel.store(true,std::sync::atomic::Ordering::Relaxed);let _=tx.send(ExportPacket::Cancel);worker.join().unwrap();return Err("Export cancelled".into());}
            let mut rgba=vec![0;config.width as usize*config.height as usize*4];
            let time=index as f64/config.fps as f64;
            for pixel in rgba.chunks_exact_mut(4){pixel.copy_from_slice(if (0.75..1.25).contains(&time){&[240,240,240,255]}else{&[20,40,100,255]});}
            let (ack,reply)=std::sync::mpsc::channel();tx.send(ExportPacket::Frame{index,rgba,ack}).unwrap();reply.recv().unwrap()?;
        }
        let (ack,reply)=std::sync::mpsc::channel();tx.send(ExportPacket::Finish(ack)).unwrap();let result=reply.recv().unwrap();worker.join().unwrap();result
    }
    #[test]
    fn repeated_native_frames_keep_h264_timestamps_and_contiguous_aac_audio(){
        use super::super::stream::{StreamConfig,AudioSource,ExportPacket};
        let folder=Path::new(env!("CARGO_MANIFEST_DIR")).join("../output/media-qa");
        std::fs::create_dir_all(&folder).unwrap();
        let nonce=SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let wav=folder.join(format!("repeat-source-{nonce}.wav"));wave(&wav);
        let output=folder.join(format!("repeat-export-{nonce}.mp4"));
        let config=StreamConfig{output_path:output.display().to_string(),width:160,height:90,
            fps:30,frame_count:60,bitrate:Some(1_000_000),codec:Default::default(),encoder_input:Default::default(),audio:vec![AudioSource{
                path:wav.display().to_string(),start:0.,source_in:0.,duration:2.,volume:1.,required:true,
                ..Default::default()}]};
        let (tx,rx)=std::sync::mpsc::sync_channel(2);
        let (ready_tx,ready_rx)=std::sync::mpsc::channel();
        let cancel=std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let worker_cancel=cancel.clone();let settings=config.clone();
        let worker=std::thread::spawn(move||stream_export(Path::new(&settings.output_path),&settings,rx,worker_cancel,ready_tx));
        ready_rx.recv().unwrap().unwrap();
        let mut red=vec![0u8;160*90*4];
        for pixel in red.chunks_exact_mut(4){pixel.copy_from_slice(&[220,40,38,255]);}
        let (ack,reply)=std::sync::mpsc::channel();
        tx.send(ExportPacket::Frame{index:0,rgba:red,ack}).unwrap();reply.recv().unwrap().unwrap();
        // 58 full frames of identical source pixels are encoded in Rust with
        // their own timestamps and PCM; nothing was transferred for them.
        let (ack,reply)=std::sync::mpsc::channel();
        tx.send(ExportPacket::Repeat{index:1,count:58,ack}).unwrap();reply.recv().unwrap().unwrap();
        let mut blue=vec![0u8;160*90*4];
        for pixel in blue.chunks_exact_mut(4){pixel.copy_from_slice(&[20,45,220,255]);}
        let (ack,reply)=std::sync::mpsc::channel();
        tx.send(ExportPacket::Frame{index:59,rgba:blue,ack}).unwrap();reply.recv().unwrap().unwrap();
        let (ack,reply)=std::sync::mpsc::channel();tx.send(ExportPacket::Finish(ack)).unwrap();
        let report=reply.recv().unwrap().unwrap();worker.join().unwrap();
        assert_eq!(report.frames_written,60);assert!(report.audio_included);
        let _runtime=MfRuntime::new().unwrap();
        let info=probe(&output).unwrap();
        assert!((info.duration_100ns.unwrap_or_default() as f64/10_000_000.-2.).abs()<0.12);
        let first=decode_preview(&output).unwrap();
        assert!(first.rgba[0]>140&&first.rgba[2]<100,"repeated stream first frame should be red");
        let source=AudioSource{path:output.display().to_string(),required:true,..Default::default()};
        let mut reader=AudioReader::new(&source).unwrap().unwrap();
        let mut rms=|time:f64|{
            let sum:f32=(0..480).map(|i|reader.at(time+i as f64/48000.).unwrap()[0].powi(2)).sum();
            (sum/480.).sqrt()
        };
        assert!(rms(0.6)<0.02);assert!(rms(1.2)>0.08,"AAC was lost or shifted while video frames repeated");
        let _=std::fs::remove_file(&output);let _=std::fs::remove_file(&wav);
    }

    #[test]
    fn native_stream_encodes_trimmed_resampled_audio_and_cleans_cancelled_output(){
        use super::super::stream::{StreamConfig,AudioSource};
        let folder=Path::new(env!("CARGO_MANIFEST_DIR")).join("../output/media-qa");std::fs::create_dir_all(&folder).unwrap();
        let nonce=SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();let wav=folder.join(format!("beep-{nonce}.wav"));wave(&wav);
        let output=folder.join(format!("audio-sync-{nonce}.mp4"));
        let mut config=StreamConfig{output_path:output.display().to_string(),width:320,height:180,fps:30,frame_count:60,bitrate:None,
            codec:Default::default(),encoder_input:Default::default(),audio:vec![AudioSource{path:wav.display().to_string(),start:0.5,source_in:0.75,duration:1.5,volume:0.8,fade_in:0.05,fade_out:0.1,required:true,..Default::default()}]};
        super::super::stream::validate_stream(&mut config).unwrap();
        config.output_path=super::super::validate_output_path(None,&config.output_path).unwrap().display().to_string();
        let report=streamed(config.clone(),None).unwrap();assert!(report.audio_included);assert_eq!(report.frames_written,60);
        let _runtime=MfRuntime::new().unwrap();let source=AudioSource{path:output.display().to_string(),start:0.,source_in:0.,duration:2.,volume:1.,fade_in:0.,fade_out:0.,required:true,..Default::default()};
        let mut audio=AudioReader::new(&source).unwrap().unwrap();
        let mut rms=|time:f64|{let mut sum=0.;for n in 0..480 {let v=audio.at(time+n as f64/48000.).unwrap()[0];sum+=v*v;}(sum/480.).sqrt()};
        let silence=rms(0.2);let before=rms(0.65);let beep=rms(0.85);let after=rms(1.4);
        assert!(silence<0.01&&before<0.01&&after<0.01,"silence windows {silence} {before} {after}");
        assert!(beep>0.12,"Encoded AAC is inaudible: RMS {beep}");
        let mut cancelled=config;let cancelled_path=folder.join(format!("cancelled-{nonce}.mp4"));cancelled.output_path=cancelled_path.display().to_string();
        assert!(streamed(cancelled,Some(4)).is_err());assert!(!cancelled_path.exists());
        println!("Native AAC sync: {} · RMS {beep:.4} · {} ms",output.display(),report.elapsed_ms);
    }

    #[test]
    fn native_audio_analysis_and_automated_retime_reach_encoded_aac() {
        use super::super::stream::{StreamConfig,AudioSource};
        let folder=Path::new(env!("CARGO_MANIFEST_DIR")).join("../output/media-qa");
        std::fs::create_dir_all(&folder).unwrap();
        let nonce=SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let wav=folder.join(format!("automation-{nonce}.wav"));
        wave(&wav);
        let analysis=analyze_audio(&wav,0.,3.).unwrap();
        assert!(analysis.has_audio && analysis.waveform.len()==1024);
        assert!(analysis.waveform[..250].iter().all(|peak|*peak<0.001));
        assert!(analysis.waveform[340..500].iter().any(|peak|*peak>0.35));
        assert!(analysis.beats.iter().any(|beat|(*beat-1.).abs()<0.09),"{:?}",analysis.beats);
        let output=folder.join(format!("retime-automation-{nonce}.mp4"));
        let source:AudioSource=serde_json::from_value(serde_json::json!({
            "path":wav,"start":0.25,"sourceIn":0.5,"duration":0.75,"volume":1.0,
            "fadeIn":0.0,"fadeOut":0.0,"required":true,
            "sourceMap":[{"time":0.0,"source":0.5},{"time":0.75,"source":2.0}],
            "gainLayers":[{"offset":0.0,"duration":0.75,"volume":1.0,"fadeIn":0.0,"fadeOut":0.0,
                "duck":[{"start":0.22,"end":0.34,"amount":0.75,"attack":0.0,"release":0.0}]}]
        })).unwrap();
        let mut config=StreamConfig{output_path:output.display().to_string(),width:160,height:90,fps:30,
            frame_count:30,bitrate:Some(1_000_000),codec:Default::default(),encoder_input:Default::default(),audio:vec![source]};
        super::super::stream::validate_stream(&mut config).unwrap();
        let report=streamed(config,None).unwrap();
        assert_eq!(report.frames_written,30);
        assert!(report.audio_included);
        let _runtime=MfRuntime::new().unwrap();
        let mut reader=AudioReader::new(&AudioSource{path:output.display().to_string(),required:true,..Default::default()}).unwrap().unwrap();
        let mut rms=|time:f64|{
            let sum:f32=(0..960).map(|i|reader.at(time+f64::from(i)/48_000.).unwrap()[0].powi(2)).sum();
            (sum/960.).sqrt()
        };
        let quiet=rms(0.35);
        let ducked=rms(0.53);
        let full=rms(0.67);
        let after=rms(0.88);
        assert!(quiet<0.015 && after<0.015 && full>0.18 && ducked>0.03 && ducked<full*0.45,
            "quiet {quiet}, ducked {ducked}, full {full}, after {after}");
        println!("Retime and ducking AAC RMS: {quiet:.4} / {ducked:.4} / {full:.4} / {after:.4}");
    }

    #[test]
    fn native_stream_supports_five_thirty_and_one_hundred_eighty_seconds(){
        use super::super::stream::StreamConfig;
        let folder=Path::new(env!("CARGO_MANIFEST_DIR")).join("../output/media-qa");std::fs::create_dir_all(&folder).unwrap();
        let nonce=SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        for seconds in [5,30,180] {
            let output=folder.join(format!("stream-{seconds}s-{nonce}.mp4"));
            let config=StreamConfig{output_path:output.display().to_string(),width:1280,height:720,fps:10,frame_count:seconds*10,bitrate:Some(2_000_000),codec:Default::default(),encoder_input:Default::default(),audio:vec![]};
            let report=streamed(config,None).unwrap();assert_eq!(report.frames_written,seconds*10);
            let info=probe(&output).unwrap();let duration=info.duration_100ns.unwrap() as f64/10_000_000.;
            assert!((duration-seconds as f64).abs()<0.11,"duration: {duration}");
            println!("Streaming benchmark {seconds}s · 1280×720 @ 10 fps · {} ms · {} bytes · {}",report.elapsed_ms,output.metadata().unwrap().len(),output.display());
        }
    }
}
