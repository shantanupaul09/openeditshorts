// Runs motion graphics. Each one is code written by the AI that draws a single frame for a given time,
// so the preview can jump anywhere and the export can draw every frame exactly.
import { useEffect, useRef, useState } from "react";
import prelude from "./graphics.worker.js?raw";
import { mediaUrl } from "./backend";
import type { Media } from "./project";

const MAIN = `
let __canvas, __setup;
__listen("message", async ({ data: m }) => {
  if (m.setup) { __setup = m.setup; return; }
  try {
    if (__canvas?.width !== m.width || __canvas?.height !== m.height) __canvas = new OffscreenCanvas(m.width, m.height);
    const ctx = __canvas.getContext("2d");
    ctx.reset();
    ctx.scale(m.width / __setup.width, m.height / __setup.height);
    Math.random = __random(7);
    __draw({ ctx, t: m.time, W: __setup.width, H: __setup.height, duration: __setup.duration, images: __setup.images });
    if (m.png) {
      const buffer = await (await __canvas.convertToBlob({ type: "image/png" })).arrayBuffer();
      __post({ id: m.id, result: buffer }, [buffer]);
    } else {
      const bitmap = __canvas.transferToImageBitmap();
      __post({ id: m.id, result: bitmap }, [bitmap]);
    }
  } catch (e) {
    __post({ id: m.id, error: String(e?.message ?? e) });
  }
});
__post({ ready: true });`;

async function loadPicture(path: string) {
  const image = new Image();
  image.crossOrigin = "anonymous";
  image.src = mediaUrl(path);
  await image.decode();
  return createImageBitmap(image);
}

/** One running graphic. Create it with `start`, and always `stop` it. */
export class Artist {
  private waiting = new Map<number, { done: (value: never) => void; fail: (e: Error) => void; timer: number }>();
  private next = 0;
  private failed: Error | null = null;
  private constructor(private worker: Worker) {
    worker.onmessage = ({ data }) => {
      const job = this.waiting.get(data.id);
      if (!job) return;
      clearTimeout(job.timer);
      this.waiting.delete(data.id);
      if (data.error) job.fail(new Error(data.error));
      else job.done(data.result as never);
    };
    worker.onerror = (e) => this.fail(new Error(e.message || "The drawing code could not run."));
  }

  static async start(media: Media, all: Media[]) {
    const graphic = media.graphic!;
    const source = `${prelude}\nconst __draw = (() => {\n"use strict";\n${graphic.code}\nreturn draw;\n})();\n${MAIN}`;
    const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
    const worker = new Worker(url);
    const artist = new Artist(worker);
    try {
      await new Promise<void>((done, fail) => {
        const timer = setTimeout(() => fail(new Error("The drawing code took too long to start.")), 8000);
        const settle = (then: () => void) => { clearTimeout(timer); then(); };
        worker.addEventListener("message", () => settle(done), { once: true });
        worker.addEventListener("error", (e) => settle(() => fail(new Error(e.message || "The drawing code could not run."))), { once: true });
      });
      const paths = graphic.images.map((id) => all.find((m) => m.id === id)?.path);
      const images = await Promise.all(paths.map((p) => (p ? loadPicture(p) : null)));
      worker.postMessage({ setup: { width: media.width, height: media.height, duration: media.duration, images } });
      return artist;
    } catch (e) {
      artist.stop();
      throw e;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  private fail(e: Error) {
    this.failed = e;
    this.worker.terminate();
    for (const job of this.waiting.values()) { clearTimeout(job.timer); job.fail(e); }
    this.waiting.clear();
  }
  stop() { this.fail(new Error("Stopped.")); }

  private ask<T>(message: object) {
    return new Promise<T>((done, fail) => {
      if (this.failed) return fail(this.failed);
      const id = this.next++;
      // A frame that never finishes means an endless loop, and only ending the worker stops that.
      const timer = window.setTimeout(() => this.fail(new Error("The drawing code took too long on one frame.")), 8000);
      this.waiting.set(id, { done: done as never, fail, timer });
      this.worker.postMessage({ id, ...message });
    });
  }
  bitmap(time: number, width: number, height: number) { return this.ask<ImageBitmap>({ time, width, height }); }
  png(time: number, width: number, height: number) { return this.ask<ArrayBuffer>({ time, width, height, png: true }); }
}

/** Draws a few frames to find mistakes, and returns a poster. */
export async function checkGraphic(media: Media, all: Media[]) {
  const artist = await Artist.start(media, all);
  try {
    const canvas = Object.assign(document.createElement("canvas"), { width: 320, height: Math.round((320 * media.height) / media.width) });
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    let best = { ink: -1, poster: "" };
    for (const part of [0, 0.15, 0.35, 0.5, 0.65, 0.85, 1]) {
      const bitmap = await artist.bitmap(part * media.duration, canvas.width, canvas.height);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, 0, 0);
      // The busiest frame makes the best poster. Count how much neighbouring pixels differ.
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      let ink = 0;
      for (let i = 16; i < data.length; i += 16) if (Math.abs(data[i] - data[i - 16]) + Math.abs(data[i + 3] - data[i - 13]) > 24) ink++;
      if (ink > best.ink) best = { ink, poster: canvas.toDataURL("image/png") };
    }
    if (best.ink < 20) throw new Error("Nothing was visible in any of the frames that were checked.");
    return best.poster;
  } finally {
    artist.stop();
  }
}

/** Draws every frame at export size, a few at a time. */
export async function renderGraphic(media: Media, all: Media[], width: number, height: number, fps: number,
  store: (frame: number, png: ArrayBuffer) => Promise<unknown>, stopped: () => boolean) {
  const frames = Math.ceil(media.duration * fps) + 1;
  let next = 0;
  await Promise.all(Array.from({ length: 3 }, async () => {
    const artist = await Artist.start(media, all);
    try {
      while (next < frames && !stopped()) {
        const frame = next++;
        await store(frame, await artist.png(Math.min(frame / fps, media.duration), width, height));
      }
    } finally {
      artist.stop();
    }
  }));
}

/** Runs a graphic for the preview. Returns a function that draws a source time onto the canvas. */
export function useArtist(media: Media, all: Media[], onFail: (reason: string) => void) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [artist, setArtist] = useState<Artist | null>(null);
  const images = media.graphic!.images.join();
  useEffect(() => {
    let current: Artist | null = null;
    let live = true;
    Artist.start(media, all).then((a) => {
      current = a;
      if (live) setArtist(a);
      else a.stop();
    }, (e) => live && onFail(e.message));
    return () => { live = false; current?.stop(); setArtist(null); };
    // The media list is a new array after every edit, but these pictures only change with their ids.
  }, [media.graphic!.code, media.duration, images]);
  return { canvas, artist };
}
