//! Renders a timeline to MP4.
//!
//! Each main clip is rendered to its own intermediate file, pairs are blended where there
//! is a transition, and the pieces are joined with overlays, text and audio on top. This
//! keeps memory flat for timelines with hundreds of cuts.
use crate::media::{last_lines, tool};
use serde::Deserialize;
use std::{fmt::Write, path::Path, process::Stdio};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, BufReader},
    process::Command,
    sync::Notify,
};

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Spec {
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    /// x264 quality. Lower is better.
    pub crf: u32,
    pub cover: bool,
    pub clips: Vec<Clip>,
    pub overlays: Vec<Overlay>,
    pub audio: Vec<Audio>,
    /// Full-frame text images in order: (image number, frames to show it for).
    pub text: Vec<(u32, u32)>,
}

/// A piece of a source file, used on the main track and for overlays.
#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Clip {
    pub path: String,
    pub image: bool,
    /// A motion graphic: `path` is a numbered picture pattern such as `g0-%05d.png`.
    pub graphic: bool,
    pub has_audio: bool,
    #[serde(rename = "in")]
    pub from: f64,
    #[serde(rename = "out")]
    pub to: f64,
    pub speed: f64,
    pub volume: f64,
    pub clean_audio: bool,
    pub brightness: f64,
    pub contrast: f64,
    /// Row-major RGB matrix for saturation and looks. None leaves color alone.
    pub matrix: Option<[f64; 9]>,
    /// Percentage of frame height.
    pub blur: f64,
    pub fade_in: f64,
    pub fade_out: f64,
    pub rotate: u32,
    pub flip: bool,
    pub zoom: f64,
    pub pan_x: f64,
    pub pan_y: f64,
    pub motion: String,
    /// Background color to remove, as `#rrggbb`. Empty keeps everything.
    pub key: String,
    pub key_range: f64,
    pub key_softness: f64,
    pub key_spill: f64,
    pub crop_left: f64,
    pub crop_right: f64,
    pub crop_top: f64,
    pub crop_bottom: f64,
    pub transition: String,
    /// Seconds shared with the clip before.
    pub overlap: f64,
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Overlay {
    pub clip: Clip,
    pub start: f64,
    pub x: f64,
    pub y: f64,
    pub scale: f64,
    pub opacity: f64,
    /// A drawn picture, white where the overlay shows. Empty for none.
    pub mask: String,
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Audio {
    pub path: String,
    #[serde(rename = "in")]
    pub from: f64,
    #[serde(rename = "out")]
    pub to: f64,
    pub start: f64,
    pub volume: f64,
    pub clean_audio: bool,
    pub fade_in: f64,
    pub fade_out: f64,
}

impl Clip {
    fn length(&self) -> f64 {
        (self.to - self.from) / self.speed
    }

    fn input(&self, cmd: &mut Command, fps: u32) {
        if self.image {
            cmd.args(["-loop", "1", "-framerate", &fps.to_string(), "-t", &self.length().to_string()]);
        } else {
            if self.graphic {
                cmd.args(["-framerate", &fps.to_string()]);
            }
            cmd.args(["-ss", &self.from.to_string(), "-t", &(self.to - self.from).to_string()]);
        }
        cmd.args(["-i", &self.path]);
    }

    fn timing(&self, fps: u32) -> String {
        let speed = if self.image { 1.0 } else { self.speed };
        format!("setpts=PTS/{speed},fps={fps}:start_time=0")
    }

    fn turn(&self, v: &mut Vec<String>) {
        match self.rotate {
            90 => v.push("transpose=1".into()),
            180 => v.push("hflip,vflip".into()),
            270 => v.push("transpose=2".into()),
            _ => {}
        }
        if self.flip {
            v.push("hflip".into());
        }
    }

    /// Makes the key color see-through. The preview's shader does the same sums.
    fn remove_background(&self, v: &mut Vec<String>) {
        if self.key.is_empty() {
            return;
        }
        let color = self.key.trim_start_matches('#');
        v.push(format!(
            "format=rgb24,format=yuva444p,chromakey=0x{color}:{}:{},format=rgba",
            self.key_range.max(0.01), self.key_softness
        ));
        let value = u32::from_str_radix(color, 16).unwrap_or(0);
        let (r, g, b) = (value >> 16, value >> 8 & 255, value & 255);
        if self.key_spill > 0.0 && g > r && g >= b {
            v.push(format!("despill=type=green:green=-{}", self.key_spill));
        } else if self.key_spill > 0.0 && b > r {
            v.push(format!("despill=type=blue:green=0:blue=-{}", self.key_spill));
        }
    }

    fn crop(&self, v: &mut Vec<String>) {
        let (w, h) = (1.0 - self.crop_left - self.crop_right, 1.0 - self.crop_top - self.crop_bottom);
        if w < 1.0 || h < 1.0 {
            v.push(format!("crop=iw*{w}:ih*{h}:iw*{}:ih*{}", self.crop_left, self.crop_top));
        }
    }

    /// The same maths as the CSS filters in the preview.
    fn color(&self, v: &mut Vec<String>) {
        if self.brightness != 1.0 || self.contrast != 1.0 {
            let curve = format!("'clip((val*{}-127.5)*{}+127.5,0,255)'", self.brightness, self.contrast);
            v.push(format!("format=rgba,lutrgb=r={curve}:g={curve}:b={curve}"));
        }
        if let Some(m) = self.matrix {
            let names = ["rr", "rg", "rb", "gr", "gg", "gb", "br", "bg", "bb"];
            let args: Vec<_> = names.iter().zip(m).map(|(n, x)| format!("{n}={:.5}", x.clamp(-2.0, 2.0))).collect();
            v.push(format!("format=rgba,colorchannelmixer={}", args.join(":")));
        }
    }
}

/// Speed, volume, clean-up and fades for one piece of sound.
fn sound(speed: f64, volume: f64, clean: bool, fade_in: f64, fade_out: f64, length: f64) -> String {
    let mut a = vec!["aresample=48000:async=1:first_pts=0".to_string()];
    if clean {
        a.push("highpass=f=80,afftdn=nf=-25".into());
    }
    let mut speed = speed;
    while speed > 2.0 {
        a.push("atempo=2".into());
        speed /= 2.0;
    }
    while speed < 0.5 {
        a.push("atempo=0.5".into());
        speed /= 0.5;
    }
    a.push(format!("atempo={speed},volume={volume},aformat=channel_layouts=stereo"));
    if fade_in > 0.0 {
        a.push(format!("afade=t=in:st=0:d={fade_in}"));
    }
    if fade_out > 0.0 {
        a.push(format!("afade=t=out:st={}:d={fade_out}", (length - fade_out).max(0.0)));
    }
    a.join(",")
}

fn check(spec: &Spec, output: &Path) -> Result<(), String> {
    if spec.clips.is_empty() {
        return Err("Add a clip to the timeline before exporting.".into());
    }
    let clips = || spec.clips.iter().chain(spec.overlays.iter().map(|o| &o.clip));
    if !clips().all(|c| (0.1..=10.0).contains(&c.speed) && c.to > c.from) {
        return Err("A clip has an invalid length or speed.".into());
    }
    if !spec.clips.iter().all(|c| TRANSITIONS.contains(&c.transition.as_str())) {
        return Err("Unknown transition.".into());
    }
    let valid_key = |k: &str| k.is_empty() || k.strip_prefix('#').is_some_and(|h| h.len() == 6 && h.chars().all(|c| c.is_ascii_hexdigit()));
    if !clips().all(|c| valid_key(&c.key)) {
        return Err("Unknown background color.".into());
    }
    for input in clips().map(|c| &c.path).chain(spec.audio.iter().map(|a| &a.path)) {
        if !Path::new(&input.replace("%05d", "00000")).exists() {
            return Err(format!("Source file is missing: {input}"));
        }
        if matches!((Path::new(input).canonicalize(), output.canonicalize()), (Ok(a), Ok(b)) if a == b) {
            return Err("Choose a different name. This would overwrite one of your source files.".into());
        }
    }
    Ok(())
}

/// FFmpeg xfade names.
const TRANSITIONS: [&str; 10] =
    ["none", "fade", "fadeblack", "wipeleft", "wiperight", "slideleft", "slideright", "slideup", "slidedown", "circleopen"];

/// `text_dir` holds the drawn pictures: titles such as `0.png`, and motion graphics.
pub async fn render(
    mut spec: Spec,
    text_dir: &Path,
    output: &Path,
    cancel: &Notify,
    progress: impl Fn(f64),
) -> Result<(), String> {
    for clip in spec.clips.iter_mut().chain(spec.overlays.iter_mut().map(|o| &mut o.clip)).filter(|c| c.graphic) {
        clip.path = text_dir.join(&clip.path).to_string_lossy().into_owned();
    }
    let spec = &spec;
    check(spec, output)?;
    let fps = spec.fps as f64;
    let dir = tempfile::tempdir().map_err(|e| e.to_string())?;

    // Round positions on the finished video, not lengths, so rounding never adds up.
    let mut spans: Vec<(i64, i64)> = vec![];
    let mut end = 0.0;
    for clip in &spec.clips {
        let start = f64::max(0.0, end - clip.overlap);
        end = start + clip.length();
        spans.push(((start * fps).round() as i64, (end * fps).round() as i64));
    }
    let total = spans.last().unwrap().1;
    if total < 1 {
        return Err("The timeline is shorter than one frame.".into());
    }
    let work: i64 = spans.iter().map(|(a, b)| b - a).sum();
    let overlap = |i: usize| if i == 0 || i >= spans.len() { 0 } else { (spans[i - 1].1 - spans[i].0).max(0) };

    let mut list = String::new();
    let mut done = 0;
    for (i, clip) in spec.clips.iter().enumerate() {
        let frames = spans[i].1 - spans[i].0;
        if frames < 1 {
            continue;
        }
        let full = dir.path().join(format!("clip{i}.mkv"));
        let report = |t: f64| progress(0.6 * ((done as f64 + t * fps) / work as f64).min(1.0));
        run(clip_command(spec, clip, frames, &full), cancel, report).await?;
        done += frames;

        let (head, tail) = (overlap(i), overlap(i + 1));
        if head > 0 {
            let name = format!("blend{i}.mkv");
            let before = dir.path().join(format!("clip{}.mkv", i - 1));
            let skip = spans[i - 1].1 - spans[i - 1].0 - head;
            let cmd = blend_command(&before, skip, &full, head, fps, &clip.transition, &dir.path().join(&name));
            run(cmd, cancel, |_| {}).await?;
            let _ = std::fs::remove_file(before);
            let _ = writeln!(list, "file {name}");
        }
        if head + tail == 0 {
            let _ = writeln!(list, "file clip{i}.mkv");
        } else if frames > head + tail {
            let name = format!("body{i}.mkv");
            let cmd = body_command(&full, head, frames - tail, fps, &dir.path().join(&name));
            run(cmd, cancel, |_| {}).await?;
            let _ = writeln!(list, "file {name}");
        }
    }
    std::fs::write(dir.path().join("list.txt"), list).map_err(|e| e.to_string())?;

    // Render beside the destination and rename, so a failed export leaves no broken file.
    let partial = output.with_extension("partial.mp4");
    let cmd = join_command(spec, dir.path(), text_dir, total as f64 / fps, &partial)?;
    let result = run(cmd, cancel, |t| progress(0.6 + 0.4 * (t * fps / total as f64).min(1.0))).await;
    if let Err(e) = result {
        let _ = std::fs::remove_file(&partial);
        return Err(e);
    }
    std::fs::rename(&partial, output).map_err(|e| format!("Could not save the video: {e}"))
}

fn ffmpeg() -> Command {
    let mut cmd = tool("ffmpeg");
    cmd.args(["-y", "-v", "error"]);
    cmd
}

/// Near-lossless and quick, for files that are read once and thrown away.
fn intermediate(cmd: &mut Command, out: &Path) {
    cmd.args(["-c:v", "libx264", "-preset", "ultrafast", "-crf", "10", "-c:a", "pcm_s16le"]).arg(out);
}

fn clip_command(spec: &Spec, c: &Clip, frames: i64, out: &Path) -> Command {
    let (w, h, fps) = (spec.width, spec.height, spec.fps);
    let length = frames as f64 / fps as f64;

    let mut v = vec![c.timing(fps)];
    c.remove_background(&mut v);
    c.turn(&mut v);
    c.crop(&mut v);
    v.push(format!("scale={w}:{h}:force_original_aspect_ratio={}", if spec.cover { "increase" } else { "decrease" }));
    c.color(&mut v);
    if c.graphic || !c.key.is_empty() {
        // See-through parts show black on the main track.
        v.push("format=gbrap,premultiply=inplace=1".into());
    }
    v.push(if spec.cover { format!("crop={w}:{h}") } else { format!("pad={w}:{h}:(ow-iw)/2:(oh-ih)/2") });
    if c.blur > 0.0 {
        v.push(format!("gblur=sigma={}", c.blur / 100.0 * h as f64));
    }
    let offset = |pan: f64| (1.0 + pan) / 2.0;
    let (x, y) = (offset(c.pan_x), offset(c.pan_y));
    if c.motion == "none" {
        if c.zoom > 1.0 {
            let even = |n: u32| ((n as f64 * c.zoom / 2.0).round() * 2.0) as u32;
            v.push(format!("scale={}:{},crop={w}:{h}:(iw-ow)*{x}:(ih-oh)*{y}", even(w), even(h)));
        }
    } else {
        let step = if c.motion == "in" { format!("0.15*on/{frames}") } else { format!("0.15*(1-on/{frames})") };
        // Zoompan moves in whole pixels, so give it a larger picture to keep the motion smooth.
        v.push(format!(
            "scale={}:{},zoompan=z='{}*(1+{step})':x='(iw-iw/zoom)*{x}':y='(ih-ih/zoom)*{y}':d=1:s={w}x{h}:fps={fps}",
            w * 2, h * 2, c.zoom
        ));
    }
    v.push("setsar=1,tpad=stop_mode=clone:stop=-1".into());
    if c.fade_in > 0.0 {
        v.push(format!("fade=t=in:st=0:d={}", c.fade_in));
    }
    if c.fade_out > 0.0 {
        v.push(format!("fade=t=out:st={}:d={}", (length - c.fade_out).max(0.0), c.fade_out));
    }
    v.push("format=yuv420p".into());

    let mut cmd = ffmpeg();
    c.input(&mut cmd, fps);
    if !c.has_audio {
        cmd.args(["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo"]);
    }
    let audio = sound(if c.has_audio { c.speed } else { 1.0 }, c.volume, c.clean_audio, c.fade_in, c.fade_out, length);
    // Capital V skips cover art.
    cmd.args(["-map", "0:V:0", "-map", if c.has_audio { "0:a:0" } else { "1:a:0" }]);
    cmd.args(["-vf", &v.join(","), "-af", &format!("{audio},apad")]);
    cmd.args(["-frames:v", &frames.to_string(), "-t", &length.to_string()]);
    intermediate(&mut cmd, out);
    cmd
}

fn blend_command(before: &Path, skip: i64, after: &Path, frames: i64, fps: f64, kind: &str, out: &Path) -> Command {
    let (skip, length) = (skip as f64 / fps, frames as f64 / fps);
    let mut cmd = ffmpeg();
    cmd.arg("-i").arg(before).arg("-i").arg(after);
    let graph = format!(
        "[0:v]trim=start={},setpts=PTS-STARTPTS,fps={fps},settb=AVTB[a];[1:v]fps={fps},settb=AVTB[b];\
         [a][b]xfade=transition={kind}:duration={length}:offset=0,format=yuv420p[v];\
         [0:a]atrim=start={skip},asetpts=PTS-STARTPTS,afade=t=out:d={length}[c];\
         [1:a]atrim=end={length},afade=t=in:d={length}[d];[c][d]amix=inputs=2:normalize=0,apad[s]",
        // Half a frame early, so a rounded timestamp cannot drop the first frame.
        (skip - 0.5 / fps).max(0.0)
    );
    cmd.args(["-filter_complex", &graph, "-map", "[v]", "-map", "[s]"]);
    cmd.args(["-frames:v", &frames.to_string(), "-t", &length.to_string()]);
    intermediate(&mut cmd, out);
    cmd
}

fn body_command(full: &Path, from: i64, to: i64, fps: f64, out: &Path) -> Command {
    let mut cmd = ffmpeg();
    cmd.arg("-i").arg(full);
    cmd.args(["-vf", &format!("trim=start_frame={from}:end_frame={to},setpts=PTS-STARTPTS")]);
    cmd.args(["-af", &format!("atrim=start={}:end={},asetpts=PTS-STARTPTS", from as f64 / fps, to as f64 / fps)]);
    intermediate(&mut cmd, out);
    cmd
}

fn join_command(spec: &Spec, dir: &Path, text_dir: &Path, total: f64, out: &Path) -> Result<Command, String> {
    let mut cmd = ffmpeg();
    cmd.args(["-f", "concat", "-safe", "0", "-i"]).arg(dir.join("list.txt"));
    let mut graph = vec!["[0:v]null[v0]".to_string()];
    let mut mix = vec!["[0:a]".to_string()];
    let mut input = 1;
    let mut layer = 0;

    for o in &spec.overlays {
        let (c, length) = (&o.clip, o.clip.length());
        c.input(&mut cmd, spec.fps);
        let mut v = vec![c.timing(spec.fps)];
        c.remove_background(&mut v);
        c.turn(&mut v);
        c.crop(&mut v);
        v.push(format!("scale={}:-2", ((spec.width as f64 * o.scale / 200.0).round() * 2.0).max(2.0)));
        c.color(&mut v);
        if c.blur > 0.0 {
            v.push(format!("gblur=sigma={}", c.blur / 100.0 * spec.height as f64));
        }
        v.push(format!("format=rgba,colorchannelmixer=aa={}", o.opacity));
        if c.fade_in > 0.0 {
            v.push(format!("fade=t=in:st=0:d={}:alpha=1", c.fade_in));
        }
        if c.fade_out > 0.0 {
            v.push(format!("fade=t=out:st={}:d={}:alpha=1", (length - c.fade_out).max(0.0), c.fade_out));
        }
        let shift = format!("setpts=PTS+{}/TB[o{input}]", o.start);
        if o.mask.is_empty() {
            graph.push(format!("[{input}:V:0]{},{shift}", v.join(",")));
        } else {
            cmd.args(["-loop", "1", "-framerate", &spec.fps.to_string(), "-i"]).arg(text_dir.join(&o.mask));
            // Multiplying by white with see-through corners clears the same corners here.
            graph.push(format!("[{input}:V:0]{}[p{input}]", v.join(",")));
            graph.push(format!("[{}:v][p{input}]scale2ref[m{input}][q{input}]", input + 1));
            graph.push(format!("[m{input}]setsar=1,format=gbrap[n{input}];[q{input}]setsar=1,format=gbrap[r{input}]"));
            graph.push(format!("[r{input}][n{input}]blend=all_mode=multiply:shortest=1,format=rgba,{shift}"));
        }
        graph.push(format!(
            "[v{layer}][o{input}]overlay=x=W*{}-w/2:y=H*{}-h/2:eof_action=pass:enable='gte(t,{})*lt(t,{})'[v{}]",
            o.x / 100.0, o.y / 100.0, o.start, o.start + length, layer + 1
        ));
        layer += 1;
        if c.has_audio && c.volume > 0.0 {
            let s = sound(c.speed, c.volume, c.clean_audio, c.fade_in, c.fade_out, length);
            graph.push(format!("[{input}:a:0]{s},adelay={}:all=1[s{input}]", (o.start * 1000.0).round()));
            mix.push(format!("[s{input}]"));
        }
        input += if o.mask.is_empty() { 1 } else { 2 };
    }

    for a in &spec.audio {
        cmd.args(["-ss", &a.from.to_string(), "-t", &(a.to - a.from).to_string(), "-i", &a.path]);
        let s = sound(1.0, a.volume, a.clean_audio, a.fade_in, a.fade_out, a.to - a.from);
        graph.push(format!("[{input}:a:0]{s},adelay={}:all=1[s{input}]", (a.start * 1000.0).round()));
        mix.push(format!("[s{input}]"));
        input += 1;
    }

    if !spec.text.is_empty() {
        // FFmpeg reads stills at 25 a second, so count frames in 1/25ths and rescale after.
        let mut list = String::from("ffconcat version 1.0\n");
        for (image, frames) in &spec.text {
            let file = text_dir.join(format!("{image}.png"));
            let file = file.to_string_lossy().replace('\\', "/").replace('\'', "'\\''");
            let _ = write!(list, "file '{file}'\nduration {:.2}\n", *frames as f64 / 25.0);
        }
        let path = dir.join("text.txt");
        std::fs::write(&path, list).map_err(|e| e.to_string())?;
        cmd.args(["-f", "concat", "-safe", "0", "-i"]).arg(path);
        graph.push(format!("[{input}:v]settb=AVTB,setpts=PTS*25/{},format=rgba[text]", spec.fps));
        graph.push(format!("[v{layer}][text]overlay=format=auto[v{}]", layer + 1));
        layer += 1;
    }

    graph.push(if mix.len() == 1 {
        "[0:a]anull[a]".into()
    } else {
        format!("{}amix=inputs={}:duration=first:normalize=0,alimiter=limit=0.97:level=0[a]", mix.concat(), mix.len())
    });
    cmd.args(["-filter_complex", &graph.join(";"), "-map", &format!("[v{layer}]"), "-map", "[a]"]);
    cmd.args(["-t", &total.to_string(), "-c:v", "libx264", "-preset", "veryfast", "-crf", &spec.crf.to_string()]);
    cmd.args(["-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"]).arg(out);
    Ok(cmd)
}

/// Runs FFmpeg, reporting output seconds. Dropping the child on cancel kills it.
async fn run(mut cmd: Command, cancel: &Notify, progress: impl Fn(f64)) -> Result<(), String> {
    cmd.args(["-progress", "pipe:1", "-nostats"]).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| format!("Could not start FFmpeg: {e}"))?;
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    let mut stderr = child.stderr.take().unwrap();
    let errors = tokio::spawn(async move {
        let mut buf = vec![];
        let _ = stderr.read_to_end(&mut buf).await;
        buf
    });
    let work = async {
        while let Ok(Some(line)) = lines.next_line().await {
            if let Some(us) = line.strip_prefix("out_time_us=").and_then(|v| v.parse::<f64>().ok()) {
                progress(us.max(0.0) / 1e6);
            }
        }
        child.wait().await
    };
    let status = tokio::select! {
        s = work => s.map_err(|e| e.to_string())?,
        _ = cancel.notified() => return Err("Export cancelled.".into()),
    };
    if status.success() {
        return Ok(());
    }
    Err(format!("FFmpeg could not finish. {}", last_lines(&errors.await.unwrap_or_default())))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::media::{artwork, make_reversed, make_still, probe, silence};

    async fn make(path: &Path, args: &[&str]) {
        let out = tool("ffmpeg").args(["-y", "-v", "error"]).args(args).arg(path).output().await.unwrap();
        assert!(out.status.success(), "{}", last_lines(&out.stderr));
    }

    fn clip(path: &Path, from: f64, to: f64) -> Clip {
        Clip {
            path: path.to_str().unwrap().into(), image: false, graphic: false, has_audio: true, from, to, speed: 1.0, volume: 1.0,
            clean_audio: false, brightness: 1.0, contrast: 1.0, matrix: None, blur: 0.0, fade_in: 0.0, fade_out: 0.0,
            rotate: 0, flip: false, zoom: 1.0, pan_x: 0.0, pan_y: 0.0, motion: "none".into(),
            transition: "none".into(), overlap: 0.0, key: String::new(), key_range: 0.12, key_softness: 0.06, key_spill: 0.6,
            crop_left: 0.0, crop_right: 0.0, crop_top: 0.0, crop_bottom: 0.0,
        }
    }

    fn spec(clips: Vec<Clip>) -> Spec {
        Spec { width: 320, height: 180, fps: 30, crf: 14, cover: false, clips, overlays: vec![], audio: vec![], text: vec![] }
    }

    async fn pixel(path: &Path, at: f64, x: u32, y: u32) -> [u8; 3] {
        let out = tool("ffmpeg")
            .args(["-v", "error", "-ss", &at.to_string(), "-i", path.to_str().unwrap(), "-frames:v", "1"])
            .args(["-vf", &format!("format=rgb24,crop=2:2:{x}:{y}:exact=1"), "-f", "rawvideo", "-"])
            .output().await.unwrap();
        out.stdout[..3].try_into().unwrap()
    }

    macro_rules! assert_pixel {
        ($out:expr, $at:expr, $x:expr, $y:expr, $want:expr) => {
            let p = pixel($out, $at, $x, $y).await;
            let want: [i32; 3] = $want;
            assert!(p.iter().zip(want).all(|(a, b)| (*a as i32 - b).abs() < 16), "at {}s: {p:?}, wanted {want:?}", $at);
        };
    }

    async fn sources(dir: &Path) -> (std::path::PathBuf, std::path::PathBuf) {
        let grey = dir.join("it's grey.mp4");
        // 1s tone, 2s silence, 1s tone.
        make(&grey, &["-f", "lavfi", "-i", "color=0x808080:s=640x360:r=25:d=4", "-f", "lavfi", "-i",
            "sine=440:d=4", "-af", "volume='if(between(t,1,3),0,1)':eval=frame", "-pix_fmt", "yuv420p"]).await;
        let red = dir.join("red.mp4");
        make(&red, &["-f", "lavfi", "-i", "color=red:s=360x640:r=30:d=2", "-pix_fmt", "yuv420p"]).await;
        (grey, red)
    }

    #[tokio::test]
    async fn cuts_speed_color_text_and_audio() {
        let dir = tempfile::tempdir().unwrap();
        let (grey, red) = sources(dir.path()).await;
        let music = dir.path().join("music.mp3");
        make(&music, &["-f", "lavfi", "-i", "sine=220:d=5"]).await;
        for (i, color) in ["black@0", "0x00ff00"].iter().enumerate() {
            let source = format!("color={color}:s=320x180,format=rgba");
            make(&dir.path().join(format!("{i}.png")), &["-f", "lavfi", "-i", &source, "-frames:v", "1"]).await;
        }

        let info = probe(grey.to_str().unwrap()).await.unwrap();
        assert_eq!((info.width, info.height, info.kind, info.has_audio), (640, 360, "video", true));
        assert_eq!(probe(dir.path().join("1.png").to_str().unwrap()).await.unwrap().kind, "image");
        let art = serde_json::to_value(artwork(grey.to_str().unwrap(), 4.0, true, true).await).unwrap();
        assert!(art["strip"].is_string());
        let peaks = art["peaks"].as_array().unwrap();
        assert!((79..=82).contains(&peaks.len()) && peaks[40] == 0.0 && peaks[5].as_f64() > Some(0.05));
        let quiet = silence(grey.to_str().unwrap(), 0.5, 4.0).await.unwrap();
        assert!(quiet.len() == 1 && (quiet[0][0] - 1.0).abs() < 0.1 && (quiet[0][1] - 3.0).abs() < 0.1, "{quiet:?}");

        let dark = Clip { brightness: 0.5, ..clip(&grey, 0.0, 1.01) };
        let fast = Clip { speed: 4.0, ..clip(&grey, 0.0, 4.0) };
        let mono = Some([0.2126, 0.7152, 0.0722].repeat(3).try_into().unwrap());
        let silent = Clip { has_audio: false, matrix: mono, fade_out: 0.5, ..clip(&red, 0.0, 2.0) };
        let mut s = spec(vec![dark, fast, silent]);
        s.text = vec![(0, 36), (1, 12), (0, 72)];
        s.audio = vec![Audio { path: music.to_str().unwrap().into(), from: 0.0, to: 5.0, start: 0.0, volume: 0.5, clean_audio: false, fade_in: 0.0, fade_out: 0.0 }];
        let out = dir.path().join("out.mp4");
        let last = std::cell::Cell::new(0.0);
        render(s.clone(), dir.path(), &out, &Notify::new(), |p| last.set(p)).await.unwrap();

        let result = probe(out.to_str().unwrap()).await.unwrap();
        assert!((result.duration - 4.01).abs() < 0.06 && last.get() > 0.9, "{}", result.duration);
        assert_pixel!(&out, 0.5, 160, 90, [64, 64, 64]);
        assert_pixel!(&out, 1.16, 160, 90, [128, 128, 128]);
        assert_pixel!(&out, 1.21, 160, 90, [0, 255, 0]);
        assert_pixel!(&out, 1.56, 160, 90, [0, 255, 0]);
        assert_pixel!(&out, 1.62, 160, 90, [128, 128, 128]);
        assert_pixel!(&out, 2.5, 160, 90, [54, 54, 54]);
        assert_pixel!(&out, 2.5, 10, 90, [0, 0, 0]);
        assert!(silence(out.to_str().unwrap(), 0.3, 4.0).await.unwrap().is_empty());
        assert!(!dir.path().join("out.partial.mp4").exists());

        let none = Notify::new();
        assert!(render(s.clone(), dir.path(), &grey, &none, |_| {}).await.unwrap_err().contains("overwrite"));
        none.notify_one();
        let out2 = dir.path().join("out2.mp4");
        assert!(render(s.clone(), dir.path(), &out2, &none, |_| {}).await.unwrap_err().contains("cancelled"));
        assert!(!out2.exists());
    }

    #[tokio::test]
    async fn transitions_overlays_and_framing() {
        let dir = tempfile::tempdir().unwrap();
        let (grey, red) = sources(dir.path()).await;
        // Left half blue, right half white.
        let halves = dir.path().join("halves.png");
        make(&halves, &["-f", "lavfi", "-i", "color=blue:s=160x180", "-f", "lavfi", "-i", "color=white:s=160x180",
            "-filter_complex", "hstack", "-frames:v", "1"]).await;
        let still = |flip, rotate| Clip { image: true, has_audio: false, flip, rotate, ..clip(&halves, 0.0, 2.0) };

        // 2s grey, 2s red overlapping by 1s, 2s still overlapping by 0.5s.
        let wipe = Clip { transition: "fade".into(), overlap: 1.0, has_audio: false, ..clip(&red, 0.0, 2.0) };
        let slide = Clip { transition: "slideleft".into(), overlap: 0.5, motion: "in".into(), ..still(true, 0) };
        let mut s = spec(vec![clip(&grey, 0.0, 2.0), wipe, slide]);
        let small = Overlay { clip: still(false, 90), start: 0.5, x: 25.0, y: 50.0, scale: 20.0, opacity: 0.5, mask: String::new() };
        let loud = Overlay { clip: clip(&grey, 0.0, 1.0), start: 3.5, x: 90.0, y: 90.0, scale: 10.0, opacity: 1.0, mask: String::new() };
        s.overlays = vec![small, loud];
        s.cover = true;
        let out = dir.path().join("out.mp4");
        render(s.clone(), dir.path(), &out, &Notify::new(), |_| {}).await.unwrap();

        let result = probe(out.to_str().unwrap()).await.unwrap();
        assert!((result.duration - 4.5).abs() < 0.06, "{}", result.duration);
        assert_pixel!(&out, 0.2, 80, 60, [128, 128, 128]);
        // Rotated 90 degrees clockwise, blue is on top. Half see-through over grey.
        assert_pixel!(&out, 0.7, 80, 75, [64, 64, 191]);
        assert_pixel!(&out, 0.7, 80, 105, [191, 191, 191]);
        assert_pixel!(&out, 1.5, 250, 90, [190, 64, 64]);
        assert_pixel!(&out, 2.2, 250, 90, [254, 0, 0]);
        // Flipped, so white is on the left.
        assert_pixel!(&out, 3.2, 60, 90, [255, 255, 255]);
        assert_pixel!(&out, 4.2, 200, 90, [0, 0, 255]);
        let quiet = silence(out.to_str().unwrap(), 0.5, 4.5).await.unwrap();
        assert!(quiet.iter().all(|[_, end]| *end < 3.7), "overlay sound is missing: {quiet:?}");

        let zoomed = Clip { zoom: 2.0, pan_x: 1.0, ..still(false, 0) };
        render(spec(vec![zoomed]), dir.path(), &out, &Notify::new(), |_| {}).await.unwrap();
        assert_pixel!(&out, 1.0, 20, 90, [255, 255, 255]);
    }

    #[tokio::test]
    async fn motion_graphics_keep_their_transparency() {
        let dir = tempfile::tempdir().unwrap();
        let (grey, _) = sources(dir.path()).await;
        // One second of clear frames, then one second of green.
        for (start, color) in [("0", "black@0"), ("30", "0x00ff00")] {
            let source = format!("color={color}:s=320x180:r=30:d=1,format=rgba");
            make(&dir.path().join("g0-%05d.png"), &["-f", "lavfi", "-i", &source, "-start_number", start]).await;
        }
        let drawn = |from, to| Clip { graphic: true, has_audio: false, ..clip(Path::new("g0-%05d.png"), from, to) };
        let mut s = spec(vec![clip(&grey, 0.0, 2.0), drawn(1.0, 2.0)]);
        s.overlays = vec![Overlay { clip: drawn(0.5, 2.0), start: 0.0, x: 50.0, y: 50.0, scale: 100.0, opacity: 1.0, mask: String::new() }];
        let out = dir.path().join("out.mp4");
        render(s, dir.path(), &out, &Notify::new(), |_| {}).await.unwrap();
        assert_pixel!(&out, 0.3, 160, 90, [128, 128, 128]);
        assert_pixel!(&out, 0.8, 160, 90, [0, 255, 0]);
        assert_pixel!(&out, 1.7, 160, 90, [128, 128, 128]);
        assert_pixel!(&out, 2.5, 160, 90, [0, 255, 0]);
    }

    #[tokio::test]
    async fn green_screen_crop_mask_reverse_and_freeze() {
        let dir = tempfile::tempdir().unwrap();
        let (grey, _) = sources(dir.path()).await;
        // A red subject on a green screen: red on the left for a second, then on the right.
        let screen = dir.path().join("screen.mp4");
        make(&screen, &["-f", "lavfi", "-i", "color=0x10c020:s=320x180:r=30:d=2", "-f", "lavfi", "-i", "sine=440:d=2", "-vf",
            "drawbox=x=40:y=40:w=80:h=100:color=red:t=fill:enable='lt(t,1)',drawbox=x=200:y=40:w=80:h=100:color=red:t=fill:enable='gte(t,1)'",
            "-pix_fmt", "yuv420p"]).await;
        let key = Clip { key: "#10c020".into(), ..clip(&screen, 0.0, 2.0) };
        let over = |clip, mask: &str| Overlay { clip, start: 0.0, x: 50.0, y: 50.0, scale: 100.0, opacity: 1.0, mask: mask.into() };
        let out = dir.path().join("out.mp4");

        let mut s = spec(vec![clip(&grey, 0.0, 2.0), key.clone()]);
        s.overlays = vec![over(key.clone(), "")];
        render(s, dir.path(), &out, &Notify::new(), |_| {}).await.unwrap();
        assert_pixel!(&out, 0.5, 80, 90, [254, 0, 0]);
        assert_pixel!(&out, 0.5, 160, 90, [128, 128, 128]);
        assert_pixel!(&out, 2.5, 160, 90, [0, 0, 0]);
        assert_pixel!(&out, 2.5, 80, 90, [254, 0, 0]);

        // Cropping to the left half stretches the red box to twice the size.
        let half = Clip { crop_right: 0.5, crop_bottom: 0.5, ..clip(&screen, 0.0, 1.0) };
        make(&dir.path().join("mask0.png"), &["-f", "lavfi", "-i", "color=white:s=320x180,format=rgba,drawbox=x=0:y=0:w=100:h=180:color=white@0:t=fill:replace=1",
            "-frames:v", "1"]).await;
        let mut s = spec(vec![clip(&grey, 0.0, 1.0)]);
        s.overlays = vec![over(half, "mask0.png"), over(clip(&grey, 0.0, 0.1), "")];
        render(s, dir.path(), &out, &Notify::new(), |_| {}).await.unwrap();
        assert_pixel!(&out, 0.5, 220, 120, [254, 0, 0]);
        assert_pixel!(&out, 0.5, 300, 120, [16, 192, 32]);
        assert_pixel!(&out, 0.5, 90, 120, [128, 128, 128]);

        let back = make_reversed(screen.to_str().unwrap(), 0.5, 2.0, dir.path()).await.unwrap();
        let info = probe(back.to_str().unwrap()).await.unwrap();
        assert!((info.duration - 1.5).abs() < 0.08 && info.has_audio, "{info:?}");
        assert_pixel!(&back, 0.2, 240, 90, [254, 0, 0]);
        assert_pixel!(&back, 0.8, 240, 90, [254, 0, 0]);
        assert_pixel!(&back, 1.3, 80, 90, [254, 0, 0]);
        let still = make_still(screen.to_str().unwrap(), 1.5, dir.path()).await.unwrap();
        assert_eq!(probe(still.to_str().unwrap()).await.unwrap().kind, "image");
        assert_pixel!(&still, 0.0, 240, 90, [254, 0, 0]);
    }
}
