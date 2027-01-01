//! Reading media files: metadata, poster frames and silence detection.
use base64::Engine;
use serde::Serialize;
use std::{hash::{Hash, Hasher}, path::{Path, PathBuf}, process::Stdio};
use tokio::process::Command;

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Probe {
    pub path: String,
    pub name: String,
    pub duration: f64,
    pub width: u32,
    pub height: u32,
    /// "video", "audio" or "image"
    pub kind: &'static str,
    pub has_audio: bool,
    pub poster: Option<String>,
}

/// FFmpeg is bundled next to the app executable.
pub fn tool(name: &str) -> Command {
    let file = format!("{name}{}", std::env::consts::EXE_SUFFIX);
    let path = if cfg!(test) {
        // Test executables live elsewhere, so use the copy made by prepare-tools.
        let prefix = format!("{name}-");
        std::fs::read_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/binaries"))
            .expect("run `npm run prepare-tools` first")
            .filter_map(|e| Some(e.ok()?.path()))
            .find(|p| p.file_name().is_some_and(|n| n.to_string_lossy().starts_with(&prefix)))
            .expect("run `npm run prepare-tools` first")
    } else {
        std::env::current_exe().unwrap_or_default().with_file_name(file)
    };
    let mut cmd = Command::new(path);
    cmd.stdin(Stdio::null()).kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // no console window
    cmd
}

pub fn last_lines(stderr: &[u8]) -> String {
    let text = String::from_utf8_lossy(stderr);
    let lines: Vec<_> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    lines[lines.len().saturating_sub(4)..].join("\n")
}

pub async fn probe(path: &str) -> Result<Probe, String> {
    let out = tool("ffprobe")
        .args(["-v", "error", "-print_format", "json", "-show_format", "-show_streams", "-i", path])
        .output()
        .await
        .map_err(|e| format!("Could not start ffprobe: {e}"))?;
    if !out.status.success() {
        return Err(format!("Could not read this file. {}", last_lines(&out.stderr)));
    }
    let json: serde_json::Value = serde_json::from_slice(&out.stdout).map_err(|e| e.to_string())?;
    let streams = json["streams"].as_array().cloned().unwrap_or_default();
    // Cover art in music files is reported as a video stream.
    let video = streams
        .iter()
        .find(|s| s["codec_type"] == "video" && s["disposition"]["attached_pic"] != 1);
    let has_audio = streams.iter().any(|s| s["codec_type"] == "audio");
    let image = json["format"]["format_name"].as_str().is_some_and(|f| f == "image2" || f.ends_with("_pipe"));
    let duration = if image {
        5.0
    } else {
        json["format"]["duration"]
            .as_str()
            .and_then(|d| d.parse::<f64>().ok())
            .filter(|d| *d > 0.0)
            .ok_or("This file has no duration. Add a video, audio or image file.")?
    };
    if video.is_none() && !has_audio {
        return Err("This file has no picture or sound.".into());
    }

    let (mut width, mut height) = (0, 0);
    if let Some(v) = video {
        width = v["width"].as_u64().unwrap_or(0) as u32;
        height = v["height"].as_u64().unwrap_or(0) as u32;
        let rotation = v["side_data_list"]
            .as_array()
            .and_then(|l| l.iter().find_map(|d| d["rotation"].as_f64()))
            .or_else(|| v["tags"]["rotate"].as_str().and_then(|r| r.parse().ok()))
            .unwrap_or(0.0);
        if (rotation.abs() as i64) % 180 == 90 {
            std::mem::swap(&mut width, &mut height);
        }
    }
    let poster = if video.is_some() { poster(path, if image { 0.0 } else { duration }).await } else { None };
    Ok(Probe {
        path: path.into(),
        name: PathBuf::from(path).file_name().unwrap_or_default().to_string_lossy().into(),
        duration,
        width,
        height,
        kind: if image { "image" } else if video.is_some() { "video" } else { "audio" },
        has_audio,
        poster,
    })
}

async fn poster(path: &str, duration: f64) -> Option<String> {
    let at = (duration / 2.0).min(1.0).to_string();
    let out = tool("ffmpeg")
        .args(["-v", "error", "-ss", &at, "-i", path, "-frames:v", "1", "-vf", "scale=-2:96"])
        .args(["-c:v", "mjpeg", "-f", "image2pipe", "-"])
        .output()
        .await
        .ok()?;
    (out.status.success() && !out.stdout.is_empty()).then(|| {
        let data = base64::engine::general_purpose::STANDARD.encode(&out.stdout);
        format!("data:image/jpeg;base64,{data}")
    })
}

#[derive(Serialize, Default)]
pub struct Artwork {
    /// `TILES` frames side by side, spread evenly over the file.
    strip: Option<String>,
    /// Loudness from 0 to 1, `PEAKS_PER_SECOND` values a second.
    peaks: Vec<f32>,
}

/// Pictures and a waveform for the timeline.
pub async fn artwork(path: &str, duration: f64, video: bool, audio: bool) -> Artwork {
    const TILES: u32 = 20;
    const PEAKS_PER_SECOND: usize = 20;
    let mut art = Artwork::default();
    if video {
        // Key frames alone are enough here, and much faster to read.
        let filter = format!("scale=-2:72,tpad=stop_mode=clone:stop_duration={duration},fps={TILES}/{duration}:start_time=0,tile={TILES}x1");
        let out = tool("ffmpeg")
            .args(["-v", "error", "-skip_frame", "nokey", "-i", path, "-an", "-vf", &filter, "-frames:v", "1"])
            .args(["-c:v", "mjpeg", "-f", "image2pipe", "-"])
            .output()
            .await;
        if let Ok(out) = out && out.status.success() && !out.stdout.is_empty() {
            let data = base64::engine::general_purpose::STANDARD.encode(&out.stdout);
            art.strip = Some(format!("data:image/jpeg;base64,{data}"));
        }
    }
    if audio {
        let out = tool("ffmpeg")
            .args(["-v", "error", "-i", path, "-map", "0:a:0", "-ac", "1", "-ar", "4000", "-f", "s16le", "-"])
            .output()
            .await;
        if let Ok(out) = out {
            let samples: Vec<i16> = out.stdout.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect();
            art.peaks = samples
                .chunks(4000 / PEAKS_PER_SECOND)
                .map(|c| (c.iter().map(|s| s.unsigned_abs()).max().unwrap_or(0) as f32 / 32768.0 * 100.0).round() / 100.0)
                .collect();
        }
    }
    art
}

/// Runs the on-device speech helper, which only exists in the macOS app.
async fn speech(args: &[&str]) -> Result<serde_json::Value, String> {
    if !cfg!(target_os = "macos") {
        return Err("Captions from speech are only available on macOS for now.".into());
    }
    let out = tool("transcribe").args(args).output().await.map_err(|e| format!("Could not start transcription: {e}"))?;
    if !out.status.success() {
        return Err(last_lines(&out.stderr));
    }
    serde_json::from_slice(&out.stdout).map_err(|e| e.to_string())
}

pub async fn speech_languages() -> Result<serde_json::Value, String> {
    speech(&["--locales"]).await
}

pub async fn transcribe(path: &str, language: &str) -> Result<serde_json::Value, String> {
    let dir = tempfile::tempdir().map_err(|e| e.to_string())?;
    let wav = dir.path().join("speech.wav");
    let out = tool("ffmpeg")
        .args(["-v", "error", "-i", path, "-map", "0:a:0", "-af", "aresample=16000:async=1:first_pts=0", "-ac", "1"])
        .arg(&wav)
        .output()
        .await
        .map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(last_lines(&out.stderr));
    }
    speech(&[&wav.to_string_lossy(), language]).await
}

/// A name for a made file that is the same for the same request, so it is only made once.
fn made(dir: &Path, path: &str, what: &str, extension: &str) -> PathBuf {
    let mut hash = std::hash::DefaultHasher::new();
    let changed = std::fs::metadata(path).and_then(|m| m.modified()).ok();
    (path, what, changed).hash(&mut hash);
    let name = Path::new(path).file_stem().unwrap_or_default().to_string_lossy();
    let name: String = name.chars().take(60).collect();
    dir.join(format!("{name} {} {:08x}.{extension}", what.split(' ').next().unwrap_or_default(), hash.finish() as u32))
}

async fn convert(mut cmd: Command) -> Result<(), String> {
    let out = cmd.output().await.map_err(|e| format!("Could not start FFmpeg: {e}"))?;
    if out.status.success() { Ok(()) } else { Err(last_lines(&out.stderr)) }
}

/// Saves a copy of part of a file that plays backwards.
pub async fn make_reversed(path: &str, from: f64, to: f64, dir: &Path) -> Result<PathBuf, String> {
    let output = made(dir, path, &format!("reversed {from} {to}"), "mp4");
    if output.exists() {
        return Ok(output);
    }
    let info = probe(path).await?;
    let temp = tempfile::tempdir().map_err(|e| e.to_string())?;
    // FFmpeg holds every frame it reverses in memory, so reverse a second at a time.
    let count = ((to - from).ceil() as usize).max(1);
    let mut list = String::new();
    for i in (0..count).rev() {
        let start = from + i as f64;
        let length = (to - start).min(1.0);
        if length < 0.02 {
            continue;
        }
        let mut cmd = tool("ffmpeg");
        cmd.args(["-y", "-v", "error", "-ss", &start.to_string(), "-t", &length.to_string(), "-i", path, "-map", "0:V:0"]);
        cmd.args(["-vf", "reverse,setpts=PTS-STARTPTS", "-c:v", "libx264", "-preset", "veryfast", "-crf", "16", "-g", "12"]);
        cmd.args(["-pix_fmt", "yuv420p", "-video_track_timescale", "90000"]).arg(temp.path().join(format!("{i}.mp4")));
        convert(cmd).await?;
        list += &format!("file {i}.mp4\n");
    }
    std::fs::write(temp.path().join("list.txt"), list).map_err(|e| e.to_string())?;
    let mut cmd = tool("ffmpeg");
    cmd.args(["-y", "-v", "error", "-f", "concat", "-i"]).arg(temp.path().join("list.txt"));
    if info.has_audio {
        cmd.args(["-ss", &from.to_string(), "-t", &(to - from).to_string(), "-i", path, "-map", "0:v", "-map", "1:a:0"]);
        cmd.args(["-af", "areverse", "-c:a", "aac", "-b:a", "192k"]);
    }
    // Finish under another name, so a stopped job is never mistaken for a finished file.
    let partial = output.with_extension("partial.mp4");
    cmd.args(["-c:v", "copy", "-movflags", "+faststart"]).arg(&partial);
    convert(cmd).await?;
    std::fs::rename(&partial, &output).map_err(|e| e.to_string())?;
    Ok(output)
}

/// Saves one frame as a picture.
pub async fn make_still(path: &str, at: f64, dir: &Path) -> Result<PathBuf, String> {
    let output = made(dir, path, &format!("still {at}"), "png");
    if !output.exists() {
        let mut cmd = tool("ffmpeg");
        cmd.args(["-y", "-v", "error", "-ss", &at.to_string(), "-i", path, "-frames:v", "1"]).arg(&output);
        convert(cmd).await?;
    }
    if output.exists() { Ok(output) } else { Err("There is no frame at that point in the video.".into()) }
}

/// Returns silent `[start, end]` ranges in source seconds.
pub async fn silence(path: &str, min_seconds: f64, duration: f64) -> Result<Vec<[f64; 2]>, String> {
    let filter = format!("silencedetect=noise=-35dB:d={}", min_seconds.max(0.1));
    let out = tool("ffmpeg")
        .args(["-hide_banner", "-nostats", "-i", path, "-vn", "-af", &filter, "-f", "null", "-"])
        .output()
        .await
        .map_err(|e| format!("Could not start FFmpeg: {e}"))?;
    if !out.status.success() {
        return Err(last_lines(&out.stderr));
    }
    Ok(parse_silence(&String::from_utf8_lossy(&out.stderr), duration))
}

fn parse_silence(log: &str, duration: f64) -> Vec<[f64; 2]> {
    let value = |line: &str, key: &str| -> Option<f64> {
        line.split(key).nth(1)?.split_whitespace().next()?.parse().ok()
    };
    let mut ranges = vec![];
    let mut start = None;
    for line in log.lines() {
        if let Some(s) = value(line, "silence_start:") {
            start = Some(s.max(0.0));
        } else if let Some(e) = value(line, "silence_end:")
            && let Some(s) = start.take()
        {
            ranges.push([s, e.min(duration)]);
        }
    }
    if let Some(s) = start {
        ranges.push([s, duration]);
    }
    ranges
}
