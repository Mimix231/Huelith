mod aurora;
mod font_catalog;
mod media;
mod projects;
mod video_library;
mod video_captions;
mod video_recordings;
mod video_workspace;
mod png_sequence;
#[cfg(windows)]
mod birefnet;
use tauri::Manager;

#[tauri::command]
async fn video_open_monitor(app:tauri::AppHandle)->Result<(),String>{
    if let Some(window)=app.get_webview_window("video-monitor"){
        window.set_focus().map_err(|e|e.to_string())?;
        return Ok(());
    }
    tauri::WebviewWindowBuilder::new(&app,"video-monitor",tauri::WebviewUrl::App("index.html?video-monitor".into()))
        .title("Huelith · Video Monitor").inner_size(960.,600.).min_inner_size(320.,220.)
        .build().map(|_|()).map_err(|e|e.to_string())
}

#[tauri::command]
async fn video_close_monitor(app:tauri::AppHandle)->Result<(),String>{
    if let Some(window)=app.get_webview_window("video-monitor"){window.close().map_err(|e|e.to_string())?;}
    Ok(())
}

/// Installed families used by all editor font pickers.
#[tauri::command]
async fn list_system_fonts() -> Vec<String> {
    tauri::async_runtime::spawn_blocking(font_catalog::installed_families)
        .await.unwrap_or_default()
}

#[tauri::command]
async fn refresh_system_fonts() -> Vec<String> {
    tauri::async_runtime::spawn_blocking(font_catalog::refresh_installed_families)
        .await.unwrap_or_default()
}

/// Return exact installed font data as binary, not a JSON array or a file path.
/// The Tauri/WebView client constructs a FontFace from these bytes so its
/// Canvas2D and GPU-overlay text matches the selected native font.
#[tauri::command]
async fn load_system_font(
    family: String, weight: u16, italic: bool,
) -> Result<tauri::ipc::Response, String> {
    let (bytes, index) = tauri::async_runtime::spawn_blocking(move || {
        font_catalog::font_bytes(&family, weight, italic)
    }).await.map_err(|e| e.to_string())??;
    // FontFace binary input doesn't expose a face selector for TTC collections.
    // Refuse an incorrect face rather than displaying a different font.
    if index != 0 {
        return Err("This font belongs to a multi-face collection that WebView cannot select explicitly".into());
    }
    Ok(tauri::ipc::Response::new(bytes))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder=tauri::Builder::default();
    #[cfg(windows)]
    let builder=builder.manage(birefnet::CutoutEngine::default());
    builder
        .manage(media::MediaExportSessions::default())
        .manage(png_sequence::PngSequences::default())
        .manage(media::NativeTimelineJobs::default())
        .manage(media::native_timeline::NativeTimelinePreviews::default())
        .manage(media::PreviewAudioSessions::default())
        .manage(video_captions::CaptionJobs::default())
        .manage(media::recording_tools::RecordingJobs::default())
        .manage(aurora::CpuImageRegistry::default())
        .manage(aurora::AuroraController::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .invoke_handler(tauri::generate_handler![
            #[cfg(windows)]
            birefnet::birefnet_predict,
            list_system_fonts,
            refresh_system_fonts,
            load_system_font,
            video_library::video_library_file,
            video_recordings::video_store_recording,
            video_workspace::video_scan_media,
            video_workspace::video_create_delivery_folder,
            video_workspace::video_write_delivery_text,
            video_workspace::video_resume_png_sequence,
            png_sequence::video_begin_png_sequence,
            png_sequence::video_source_revisions,
            png_sequence::video_push_png_frame,
            png_sequence::video_finish_png_sequence,
            png_sequence::video_cancel_png_sequence,
            video_workspace::video_open_delivery,
            video_open_monitor,
            video_close_monitor,
            video_captions::video_transcribe,
            video_captions::video_cancel_transcription,
            projects::write_project_atomic,
            projects::read_project_file,
            projects::video_collect_project,
            media::gpu_scene::media_render_gpu_scene,
            media::media_gpu_open_sources,
            media::media_gpu_acquire_frames,
            media::media_gpu_close_sources,
            media::media_capabilities,
            media::media_probe_file,
            media::media_analyze_audio,
            media::media_open_preview_audio,
            media::media_read_preview_audio,
            media::media_close_preview_audio,
            media::media_decode_preview,
            media::media_export_test_pattern,
            media::media_transcode_file,
            media::recording_tools::video_prepare_recording,
            media::recording_tools::video_find_cached_proxies,
            media::recording_tools::video_remove_cached_proxy,
            media::recording_tools::video_scene_cuts,
            media::recording_tools::video_measure_loudness,
            media::recording_tools::video_cancel_recording,
            media::recording_tools::video_recording_timecode,
            media::media_encode_rgba_frames,
            media::media_authorize_source,
            media::native_timeline::media_export_native_timeline,
            media::native_timeline::media_open_native_preview,
            media::native_timeline::media_read_native_preview,
            media::native_timeline::media_close_native_preview,
            media::native_timeline::media_render_native_png,
            media::native_timeline::media_cancel_native_timeline,
            media::media_begin_export,
            media::media_push_export_frame,
            media::media_repeat_export_frames,
            media::media_finish_export,
            media::media_cancel_export,
            aurora::aurora_cpu_info,
            aurora::aurora_register_image,
            aurora::aurora_register_image_raw,
            aurora::aurora_release_image,
            aurora::aurora_render_cpu,
            aurora::aurora_cpu_self_test,
            aurora::aurora_set_graph_budget,
            aurora::aurora_backend_status,
            aurora::aurora_select_backend,
            aurora::aurora_render_graph,
            aurora::aurora_render_graph_bytes,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Huelith");
}
