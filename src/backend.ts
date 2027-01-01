import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open, save } from "@tauri-apps/plugin-dialog";
import { useEffect, useState } from "react";
import { type Clip, type Media, type Overlay, type Project, type Word, SIZES, colorMatrix, framing, place, totalLength } from "./project";
import { renderGraphic } from "./graphics";
import { drawText, textRuns } from "./titles";

// --- Files ---

const MEDIA_EXTENSIONS = [
  "mp4", "mov", "m4v", "webm", "mkv", "avi", "mp3", "wav", "m4a", "aac", "flac", "ogg", "png", "jpg", "jpeg", "webp", "gif", "bmp",
];
const PROJECT_FILTER = [{ name: "OpenEditShorts project", extensions: ["openedit"] }];

export const mediaUrl = (path: string) => convertFileSrc(path);
export const openMedia = (path: string) => invoke<Omit<Media, "id">>("open_media", { path });
export const pickMedia = async () =>
  (await open({ multiple: true, filters: [{ name: "Video, audio and images", extensions: MEDIA_EXTENSIONS }] })) ?? [];

/** Saves to `path`, or asks where. Returns the path, or null if the dialog was closed. */
export async function saveProject(p: Project, path: string | null) {
  path ??= await save({ defaultPath: "My project.openedit", filters: PROJECT_FILTER });
  if (path) await invoke("save_project", { path, contents: JSON.stringify(p) });
  return path;
}
export async function loadProject() {
  const path = await open({ filters: PROJECT_FILTER });
  return path ? { path, contents: await invoke<string>("load_project", { path }) } : null;
}

// --- Analysis. Results are kept per file, because source files do not change. ---

function remember<A extends unknown[], T>(key: (...args: A) => string, load: (...args: A) => Promise<T>) {
  const cache = new Map<string, Promise<T>>();
  return (...args: A) => {
    const k = key(...args);
    let result = cache.get(k);
    if (!result) {
      result = load(...args);
      cache.set(k, result);
      result.catch(() => cache.delete(k));
    }
    return result;
  };
}

export const findSilence = remember(
  (m: Media, minSeconds: number) => `${minSeconds}|${m.path}`,
  (m, minSeconds) => invoke<[number, number][]>("detect_silence", { path: m.path, minSeconds, duration: m.duration }),
);

/** `strip` is 20 frames side by side. `peaks` has 20 loudness values a second. */
export interface Artwork { strip: string | null; peaks: number[] }
const artwork = remember(
  (m: Media) => m.path,
  (m) => invoke<Artwork>("media_artwork", { path: m.path, duration: m.duration, video: m.kind === "video", audio: m.hasAudio }),
);
export function useArtwork(media: Media): Artwork | undefined {
  const [art, setArt] = useState<Artwork>();
  useEffect(() => {
    if (media.kind === "graphic") return;
    let live = true;
    artwork(media).then((a) => live && setArt(a), () => {});
    return () => { live = false; };
  }, [media.path]);
  return art;
}

export interface Language { id: string; name: string; installed: boolean }
export const speechLanguages = remember(() => "", () => invoke<Language[]>("speech_languages"));
export const transcribe = (path: string, language: string) => invoke<Word[]>("transcribe", { path, language });

/** Makes a reversed copy of part of a file, or a still picture of one moment. Times are source seconds. */
export const makeMedia = (m: Media, kind: "reversed" | "still", from: number, to: number) => {
  if (m.kind !== "video") throw new Error("This works on video clips only.");
  // The very last moment of a file has no frame of its own.
  return invoke<Omit<Media, "id">>("make_media", { path: m.path, kind, from: kind === "still" ? Math.max(0, Math.min(from, m.duration - 0.1)) : from, to });
};

// --- Export ---

export interface ExportOptions { scale: number; fps: number; crf: number }

export const CORNER = 0.08;
function drawMask(ctx: CanvasRenderingContext2D, mask: Overlay["mask"], w: number, h: number) {
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  if (mask === "circle") ctx.arc(w / 2, h / 2, Math.min(w, h) / 2, 0, Math.PI * 2);
  else ctx.roundRect(0, 0, w, h, Math.min(w, h) * CORNER);
  ctx.fill();
}

const storeFrame = (name: string, png: ArrayBuffer) => invoke("add_frame", new Uint8Array(png), { headers: { name } });

/** Returns false if the user closed the save dialog. `stopped` is checked between drawn frames. */
export async function exportVideo(p: Project, options: ExportOptions, report: (stage: string, fraction: number) => void, stopped: () => boolean) {
  const output = await save({ defaultPath: "My video.mp4", filters: [{ name: "MP4 video", extensions: ["mp4"] }] });
  if (!output) return false;
  const { fps, crf } = options;
  const [width, height] = SIZES[p.aspect].map((n) => Math.round((n * options.scale) / 2) * 2);
  const total = totalLength(p);
  const media = new Map(p.media.map((m) => [m.id, m]));

  const overlays = p.overlays.filter((o) => o.start < total);
  const graphics = p.media.filter((m) => m.kind === "graphic" && [...p.clips, ...overlays].some((c) => c.mediaId === m.id));

  const piece = (c: Clip, overlap = 0) => {
    const m = media.get(c.mediaId)!;
    return {
      path: m.kind === "graphic" ? `g${graphics.indexOf(m)}-%05d.png` : m.path, image: m.kind === "image", graphic: m.kind === "graphic", hasAudio: m.hasAudio, in: c.in, out: c.out, speed: c.speed, volume: c.volume,
      cleanAudio: c.cleanAudio, brightness: c.brightness, contrast: c.contrast, matrix: colorMatrix(c), blur: c.blur,
      key: c.key, keyRange: c.keyRange, keySoftness: c.keySoftness, keySpill: c.keySpill,
      cropLeft: c.cropLeft, cropRight: c.cropRight, cropTop: c.cropTop, cropBottom: c.cropBottom, fadeIn: c.fadeIn, fadeOut: c.fadeOut, rotate: c.rotate, flip: c.flip, zoom: c.zoom, panX: c.panX, panY: c.panY,
      motion: c.motion, transition: overlap ? c.transition : "none", overlap,
    };
  };

  const check = () => { if (stopped()) throw new Error("Export cancelled."); };
  await invoke("begin_frames");
  const work = graphics.reduce((sum, m) => sum + Math.ceil(m.duration * fps) + 1, 0);
  let drawn = 0;
  for (const [g, m] of graphics.entries()) {
    report("Drawing motion graphics", drawn / work);
    await renderGraphic(m, p.media, width, height, fps, async (frame, png) => {
      await storeFrame(`g${g}-${String(frame).padStart(5, "0")}`, png);
      report("Drawing motion graphics", ++drawn / work);
    }, stopped);
    check();
  }

  report("Drawing text", 0);
  const { states, runs } = textRuns(p, Math.round(total * fps), fps);
  const canvas = Object.assign(document.createElement("canvas"), { width, height });
  const ctx = canvas.getContext("2d")!;
  for (const [index, state] of states.entries()) {
    ctx.clearRect(0, 0, width, height);
    drawText(ctx, state, p.captions, width, height);
    const png = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png"));
    if (!png) throw new Error("Could not draw the titles.");
    await storeFrame(String(index), await png.arrayBuffer());
    check();
    report("Drawing text", (index + 1) / states.length);
  }

  const maskName = (o: Overlay, i: number) => (o.mask === "none" ? "" : `mask${i}`);
  for (const [i, o] of overlays.entries()) {
    if (o.mask === "none") continue;
    const { seen } = framing(o, media.get(o.mediaId)!);
    canvas.width = Math.max(2, Math.round((width * o.scale) / 100));
    canvas.height = Math.max(2, Math.round((canvas.width * seen[1]) / seen[0]));
    drawMask(ctx, o.mask, canvas.width, canvas.height);
    const png = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png"));
    await storeFrame(maskName(o, i), await png!.arrayBuffer());
  }

  const spec = {
    width, height, fps, crf, cover: p.fit === "cover",
    clips: place(p.clips).map(({ clip, overlap }) => piece(clip, overlap)),
    overlays: overlays.map((o, i) => ({ clip: piece(o), mask: maskName(o, i) && `${maskName(o, i)}.png`, start: o.start, x: o.x, y: o.y, scale: o.scale, opacity: o.opacity })),
    audio: p.audio.filter((a) => a.start < total && a.volume > 0)
      .map(({ id: _id, mediaId, ...a }) => ({ ...a, path: media.get(mediaId)!.path })),
    text: runs,
  };
  report("Rendering", 0);
  const stop = await listen<number>("export-progress", (e) => report("Rendering", e.payload));
  try {
    await invoke("export_video", { spec, output });
  } finally {
    stop();
  }
  return true;
}
export const cancelExport = () => invoke("cancel_export");

// --- AI ---

/** `tool` providers use a command-line tool that is already signed in. The others need an API key. */
export const PROVIDERS: Record<Provider, { name: string; model: string; tool?: string; note?: string; keyUrl?: string }> = {
  claudeCode: { name: "Claude Code", model: "", tool: "claude", note: "Uses the Claude account you signed in to with Claude Code." },
  codex: { name: "ChatGPT (Codex)", model: "", tool: "codex", note: "Uses the ChatGPT account you signed in to with Codex." },
  claude: { name: "Claude API", model: "claude-opus-5-6", keyUrl: "platform.claude.com" },
  openai: { name: "OpenAI API", model: "gpt-6.2-sol", keyUrl: "platform.openai.com" },
  gemini: { name: "Gemini API", model: "gemini-3.8-flash", keyUrl: "aistudio.google.com" },
  compatible: { name: "Local or other", model: "" },
};
export type Provider = "claudeCode" | "codex" | "claude" | "openai" | "gemini" | "compatible";
export interface AiSettings { provider: Provider; models: Record<Provider, string>; baseUrl: string }

const SETTINGS = "openeditshorts-ai";
export function loadAiSettings(): AiSettings {
  const models = Object.fromEntries(Object.entries(PROVIDERS).map(([k, v]) => [k, v.model])) as AiSettings["models"];
  const saved = JSON.parse(localStorage.getItem(SETTINGS) ?? "{}");
  return { provider: "claudeCode", baseUrl: "http://localhost:11434/v1", ...saved, models: { ...models, ...saved.models } };
}
export const storeAiSettings = (s: AiSettings) => localStorage.setItem(SETTINGS, JSON.stringify(s));

/** Resolves when the tool is installed and signed in. Otherwise rejects with what to do. */
export const toolStatus = (tool: Provider) => invoke<void>("tool_status", { tool });
export const hasKey = (provider: Provider) => invoke<boolean>("has_key", { provider });
export const saveKey = (provider: Provider, key: string) => invoke("save_key", { provider, key });
export const askAi = (s: AiSettings, system: string, prompt: string, schema: object) =>
  invoke<string>("ask_ai", {
    request: { provider: s.provider, model: s.models[s.provider].trim(), baseUrl: s.baseUrl.trim(), system, prompt, schema },
  });
export const cancelAi = () => invoke("cancel_ai");
