//! Keep full-size BiRefNet weights and inference allocations in native memory.
use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
};

use ort::{ep::DirectML, session::Session, value::Tensor};
use tauri::{
    ipc::{InvokeBody, Request, Response},
    Manager,
};

const SIDE: usize = 1024;
const PIXELS: usize = SIDE * SIDE;
const WEIGHT_BYTES: u64 = 972_666_916;
const MEAN: [f32; 3] = [0.485, 0.456, 0.406];
const STD: [f32; 3] = [0.229, 0.224, 0.225];

#[derive(Default)]
pub struct CutoutEngine(Arc<Mutex<Option<LoadedModel>>>);

struct LoadedModel {
    session: Session,
    accelerated: bool,
}

fn error_text(error: impl std::fmt::Display) -> String {
    error.to_string()
}

fn init_runtime(runtime: &Path) -> Result<bool, String> {
    static RUNTIME: OnceLock<Result<bool, String>> = OnceLock::new();
    RUNTIME
        .get_or_init(|| {
            let accelerated = ort::util::preload_dylib(runtime.join("DirectML.dll")).is_ok();
            ort::init_from(runtime.join("onnxruntime.dll"))
                .map_err(|error| format!("Could not load the installed BiRefNet runtime: {error}"))?
                .with_name("Huelith Cutout")
                .commit();
            Ok(accelerated)
        })
        .clone()
}

fn open_model(path: &Path, accelerated: bool) -> Result<LoadedModel, String> {
    let threads = std::thread::available_parallelism()
        .map_or(4, |count| count.get().saturating_sub(2).clamp(2, 8));
    let mut builder = Session::builder()
        .map_err(error_text)?
        .with_intra_threads(threads)
        .map_err(error_text)?
        .with_parallel_execution(false)
        .map_err(error_text)?;
    if accelerated {
        builder = builder
            .with_memory_pattern(false)
            .map_err(error_text)?
            .with_execution_providers([DirectML::default()
                .with_device_id(0)
                .build()
                .error_on_failure()])
            .map_err(error_text)?;
    }
    let session = builder.commit_from_file(path).map_err(error_text)?;
    Ok(LoadedModel {
        session,
        accelerated,
    })
}

fn normalize(pixels: &[u8]) -> Vec<f32> {
    let mut values = vec![0.0; PIXELS * 3];
    for (index, pixel) in pixels.chunks_exact(4).enumerate() {
        for channel in 0..3 {
            values[channel * PIXELS + index] =
                (f32::from(pixel[channel]) / 255.0 - MEAN[channel]) / STD[channel];
        }
    }
    values
}

fn infer(session: &mut Session, pixels: &[u8]) -> Result<Vec<u8>, String> {
    let input = Tensor::from_array(([1, 3, SIDE, SIDE], normalize(pixels))).map_err(error_text)?;
    let outputs = session
        .run(ort::inputs!["input_image"=>input])
        .map_err(error_text)?;
    let (shape, scores) = outputs
        .get("output_image")
        .ok_or("BiRefNet returned no foreground mask")?
        .try_extract_tensor::<f32>()
        .map_err(error_text)?;
    if shape.as_ref() != [1, 1, SIDE as i64, SIDE as i64] || scores.len() != PIXELS {
        return Err("BiRefNet returned invalid foreground dimensions".into());
    }
    Ok(bytemuck::cast_slice(scores).to_vec())
}

fn predict(
    cache: &Mutex<Option<LoadedModel>>,
    model: &Path,
    runtime: &Path,
    pixels: &[u8],
) -> Result<Vec<u8>, String> {
    let mut cached = cache
        .lock()
        .map_err(|_| "The Cutout engine is unavailable")?;
    if cached.is_none() {
        if std::fs::metadata(model).map_or(true, |file| file.len() != WEIGHT_BYTES) {
            return Err("The installed full BiRefNet model is missing or incomplete".into());
        }
        let gpu = init_runtime(runtime)?;
        let accelerated = gpu.then(|| open_model(model, true)).and_then(Result::ok);
        *cached = Some(match accelerated {
            Some(loaded) => loaded,
            None => open_model(model, false)?,
        });
    }
    let loaded = cached.as_mut().ok_or("BiRefNet did not open")?;
    let output = infer(&mut loaded.session, pixels);
    if output.is_ok() || !loaded.accelerated {
        return output;
    }

    *cached = None;
    let mut cpu = open_model(model, false)?;
    let output = infer(&mut cpu.session, pixels);
    *cached = Some(cpu);
    output
}

fn development_files() -> (PathBuf, PathBuf) {
    let crate_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
    let arch = if cfg!(target_arch = "aarch64") {
        "arm64"
    } else {
        "x64"
    };
    (
        crate_dir.join("resources/models/birefnet/model.onnx"),
        crate_dir
            .join("../node_modules/onnxruntime-node/bin/napi-v3/win32")
            .join(arch),
    )
}

fn resources(app: &tauri::AppHandle) -> Result<(PathBuf, PathBuf), String> {
    if cfg!(debug_assertions) {
        return Ok(development_files());
    }
    let root = app
        .path()
        .resource_dir()
        .map_err(error_text)?
        .join("models/birefnet");
    Ok((root.join("onnx/model.onnx"), root.join("native")))
}

#[tauri::command]
pub async fn birefnet_predict(
    app: tauri::AppHandle,
    engine: tauri::State<'_, CutoutEngine>,
    request: Request<'_>,
) -> Result<Response, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("BiRefNet requires RGBA pixels".into());
    };
    if bytes.len() != PIXELS * 4 {
        return Err("BiRefNet requires a 1024 × 1024 RGBA image".into());
    }
    let pixels = bytes.clone();
    let cache = engine.0.clone();
    let (model, runtime) = resources(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        predict(&cache, &model, &runtime, &pixels).map(Response::new)
    })
    .await
    .map_err(error_text)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "runs the full bundled 973 MB model on real Night Run artwork"]
    fn bundled_birefnet_keeps_the_subject() {
        let (model, runtime) = development_files();
        let artwork = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../public/video-library/previews/night-run.png");
        let image = image::open(artwork)
            .unwrap()
            .resize_exact(
                SIDE as u32,
                SIDE as u32,
                image::imageops::FilterType::CatmullRom,
            )
            .to_rgba8();
        let cache = Mutex::new(None);
        let started = std::time::Instant::now();
        let bytes = predict(&cache, &model, &runtime, image.as_raw()).unwrap();
        let score = |x: f64, y: f64| {
            let index = ((y * SIDE as f64) as usize * SIDE + (x * SIDE as f64) as usize) * 4;
            f32::from_le_bytes(bytes[index..index + 4].try_into().unwrap())
        };
        for (x, y) in [(0.52, 0.39), (0.51, 0.63)] {
            assert!(score(x, y) > 4.0, "subject {x},{y}");
        }
        for (x, y) in [(0.05, 0.045), (0.95, 0.1), (0.8, 0.83)] {
            assert!(score(x, y) < -4.0, "background {x},{y}");
        }
        let loaded = cache.lock().unwrap();
        println!(
            "Full BiRefNet via {} took {} ms",
            if loaded.as_ref().unwrap().accelerated {
                "DirectML"
            } else {
                "CPU"
            },
            started.elapsed().as_millis()
        );
    }
}
