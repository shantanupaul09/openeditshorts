mod ai;
mod cli;
mod export;
mod media;

use std::{path::PathBuf, sync::{Arc, Mutex}};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::Notify;

/// Lets a running job be cancelled. Only one of each kind runs at a time.
#[derive(Default)]
struct Job(Mutex<Option<Arc<Notify>>>);

impl Job {
    fn start(&self) -> Result<Running<'_>, String> {
        let mut current = self.0.lock().unwrap();
        if current.is_some() {
            return Err("This is already running.".into());
        }
        let cancel = Arc::new(Notify::new());
        *current = Some(cancel.clone());
        Ok(Running { job: self, cancel })
    }
    fn cancel(&self) {
        if let Some(cancel) = self.0.lock().unwrap().as_ref() {
            cancel.notify_one();
        }
    }
}

struct Running<'a> {
    job: &'a Job,
    cancel: Arc<Notify>,
}
impl Drop for Running<'_> {
    fn drop(&mut self) {
        *self.job.0.lock().unwrap() = None;
    }
}

#[derive(Default)]
struct Export {
    job: Job,
    frames: Mutex<Option<Arc<tempfile::TempDir>>>,
}

#[derive(Default)]
struct Assistant(Job);

/// Reads a file's details and lets the preview play it.
#[tauri::command]
async fn open_media(app: AppHandle, path: String) -> Result<media::Probe, String> {
    let probe = media::probe(&path).await?;
    app.asset_protocol_scope().allow_file(&path).map_err(|e| e.to_string())?;
    Ok(probe)
}

/// Makes a file from part of another: `reversed` from one time to another, or a `still` at a time.
/// It is kept in the app's data folder, because projects refer to it.
#[tauri::command]
async fn make_media(app: AppHandle, path: String, kind: String, from: f64, to: f64) -> Result<media::Probe, String> {
    let dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("Made clips");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let made = match kind.as_str() {
        "reversed" => media::make_reversed(&path, from, to, &dir).await?,
        "still" => media::make_still(&path, from, &dir).await?,
        _ => return Err("Unknown kind of clip.".into()),
    };
    open_media(app, made.to_string_lossy().into_owned()).await
}

#[tauri::command]
async fn detect_silence(path: String, min_seconds: f64, duration: f64) -> Result<Vec<[f64; 2]>, String> {
    media::silence(&path, min_seconds, duration).await
}

#[tauri::command]
async fn media_artwork(path: String, duration: f64, video: bool, audio: bool) -> media::Artwork {
    media::artwork(&path, duration, video, audio).await
}

#[tauri::command]
async fn speech_languages() -> Result<serde_json::Value, String> {
    media::speech_languages().await
}

#[tauri::command]
async fn transcribe(path: String, language: String) -> Result<serde_json::Value, String> {
    media::transcribe(&path, &language).await
}

/// Starts a new set of drawn pictures for the next export.
#[tauri::command]
fn begin_frames(state: State<'_, Export>) -> Result<(), String> {
    *state.frames.lock().unwrap() = Some(Arc::new(tempfile::tempdir().map_err(|e| e.to_string())?));
    Ok(())
}

/// Receives one picture as raw PNG bytes. Titles are named "0", "1" and so on, and
/// motion graphics "g0-00000", "g0-00001" and so on.
#[tauri::command]
fn add_frame(state: State<'_, Export>, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(png) = request.body() else {
        return Err("Expected image data.".into());
    };
    let name = request.headers().get("name").and_then(|v| v.to_str().ok()).unwrap_or_default();
    if name.is_empty() || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("Invalid picture name.".into());
    }
    let dir = state.frames.lock().unwrap().clone().ok_or("The export was not started.")?;
    std::fs::write(dir.path().join(format!("{name}.png")), png).map_err(|e| format!("Could not store a frame: {e}"))
}

#[tauri::command]
async fn export_video(app: AppHandle, state: State<'_, Export>, spec: export::Spec, output: PathBuf) -> Result<(), String> {
    let running = state.job.start()?;
    let frames = state.frames.lock().unwrap().take().ok_or("The export was not started.")?;
    export::render(spec, frames.path(), &output, &running.cancel, |p| {
        let _ = app.emit("export-progress", p);
    })
    .await
}

#[tauri::command]
fn cancel_export(state: State<'_, Export>) {
    state.job.cancel();
}

fn project_path(path: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(path);
    if path.extension().is_some_and(|e| e == "openedit") {
        Ok(path)
    } else {
        Err("Project files must end in .openedit".into())
    }
}

#[tauri::command(async)]
fn save_project(path: String, contents: String) -> Result<(), String> {
    std::fs::write(project_path(&path)?, contents).map_err(|e| format!("Could not save the project: {e}"))
}

#[tauri::command(async)]
fn load_project(path: String) -> Result<String, String> {
    std::fs::read_to_string(project_path(&path)?).map_err(|e| format!("Could not open the project: {e}"))
}

#[tauri::command(async)]
fn has_key(provider: String) -> Result<bool, String> {
    Ok(ai::read_key(&provider)?.is_some())
}

#[tauri::command(async)]
fn save_key(provider: String, key: String) -> Result<(), String> {
    ai::write_key(&provider, key.trim())
}

/// Checks a command-line tool's sign-in. `tool` is "claudeCode" or "codex".
#[tauri::command]
async fn tool_status(tool: String) -> Result<(), String> {
    cli::status(if tool == "claudeCode" { "claude" } else { "codex" }).await
}

#[tauri::command]
async fn ask_ai(state: State<'_, Assistant>, request: ai::Request) -> Result<String, String> {
    let running = state.0.start()?;
    let key = match request.provider.as_str() {
        "claudeCode" | "codex" => None,
        provider => ai::read_key(provider)?,
    };
    tokio::select! {
        reply = ai::complete(request, key) => reply,
        _ = running.cancel.notified() => Err("Stopped.".into()),
    }
}

#[tauri::command]
fn cancel_ai(state: State<'_, Assistant>) {
    state.0.cancel();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Export::default())
        .manage(Assistant::default())
        .invoke_handler(tauri::generate_handler![
            open_media, detect_silence, export_video, cancel_export, save_project, load_project,
            has_key, save_key, ask_ai, cancel_ai, tool_status, media_artwork, speech_languages, transcribe,
            begin_frames, add_frame, make_media
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
