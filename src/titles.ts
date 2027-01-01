// Draws titles and captions for both the preview and the export, so they always match.
import { type Caption, type Captions, type Font, type Project, type Title, captionLines, clamp } from "./project";

const FACES: Record<Font, string> = {
  clean: '700 1px "Avenir Next", "Segoe UI", system-ui, sans-serif',
  classic: '700 1px Baskerville, Georgia, serif',
  poster: '400 1px Impact, "Arial Narrow", sans-serif',
  marker: '700 1px "Marker Felt", "Comic Sans MS", cursive',
};
const ANIMATION_SECONDS = 0.35;

/** What is on screen at one moment. Two moments with equal JSON look identical. */
export interface TextState { titles: { title: Title; level: number }[]; caption: { line: Caption; spoken: number } | null }

export function textAt(titles: Title[], lines: Caption[], time: number): TextState {
  return {
    titles: titles.filter((t) => time >= t.start && time < t.end).map((title) => {
      const near = Math.min(time - title.start, title.end - time) / Math.min(ANIMATION_SECONDS, (title.end - title.start) / 2);
      return { title, level: title.animation === "none" ? 1 : Math.round(clamp(near, 0, 1) * 20) / 20 };
    }),
    caption: caption(lines, time),
  };
}

function caption(lines: Caption[], time: number) {
  const line = lines.find((l) => time >= l.start && time < l.end);
  return line ? { line, spoken: line.words.findLastIndex((w) => w.start <= time + 1e-6) } : null;
}

export const textLines = (p: Project) => (p.captions.on ? captionLines(p) : []);

function setFont(ctx: CanvasRenderingContext2D, font: Font, size: number) {
  ctx.font = FACES[font].replace("1px", `${size}px`);
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";
}

function shadow(ctx: CanvasRenderingContext2D, size: number) {
  ctx.shadowColor = "rgba(0,0,0,0.7)";
  ctx.shadowBlur = size * 0.2;
  ctx.shadowOffsetY = size * 0.04;
}

function layout(ctx: CanvasRenderingContext2D, t: Title, width: number, height: number) {
  const size = (t.size / 100) * height;
  setFont(ctx, t.font, size);
  const lines: string[] = [];
  for (const paragraph of t.text.split("\n")) {
    let line = "";
    for (const word of paragraph.split(" ")) {
      const next = line ? `${line} ${word}` : word;
      if (line && ctx.measureText(next).width > width * 0.88) {
        lines.push(line);
        line = word;
      } else line = next;
    }
    lines.push(line);
  }
  return { size, lines, step: size * 1.18, block: size * 1.18 * lines.length, wide: Math.max(...lines.map((l) => ctx.measureText(l).width)) };
}

const ruler = () => document.createElement("canvas").getContext("2d")!;
/** The size a title takes up, for the handles in the preview. */
export function titleBox(t: Title, width: number, height: number) {
  const { wide, block, size } = layout(ruler(), t, width, height);
  return { width: wide + size * 0.7, height: block + size * 0.24 };
}

function drawTitle(ctx: CanvasRenderingContext2D, t: Title, level: number, width: number, height: number) {
  const { size, lines, step, block, wide } = layout(ctx, t, width, height);
  const ease = 1 - (1 - level) ** 3;
  ctx.globalAlpha = ease;
  ctx.translate((t.x / 100) * width, (t.y / 100) * height);
  if (t.animation === "rise") ctx.translate(0, (1 - ease) * size * 0.8);
  if (t.animation === "pop") ctx.scale(0.7 + 0.3 * ease, 0.7 + 0.3 * ease);
  let ink = t.color;
  if (t.style === "box") {
    ctx.fillStyle = t.color;
    ctx.beginPath();
    ctx.roundRect(-wide / 2 - size * 0.35, -block / 2 - size * 0.12, wide + size * 0.7, block + size * 0.24, size * 0.14);
    ctx.fill();
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(t.color.slice(i, i + 2), 16));
    ink = r * 0.3 + g * 0.59 + b * 0.11 > 140 ? "#161616" : "#ffffff";
  }
  lines.forEach((line, i) => {
    const y = -block / 2 + step * (i + 0.5);
    if (t.style === "outline") {
      ctx.lineJoin = "round";
      ctx.lineWidth = size * 0.16;
      ctx.strokeStyle = "#000000";
      ctx.strokeText(line, 0, y);
    }
    if (t.style === "shadow") shadow(ctx, size);
    ctx.fillStyle = ink;
    ctx.fillText(line, 0, y);
  });
}

function drawCaption(ctx: CanvasRenderingContext2D, c: Captions, line: Caption, spoken: number, width: number, height: number) {
  let size = (c.size / 100) * Math.min(height, width * 1.2);
  setFont(ctx, "clean", size);
  const text = line.words.map((w) => w.text).join(" ");
  const fit = (width * 0.9) / ctx.measureText(text).width;
  if (fit < 1) setFont(ctx, "clean", (size *= fit));
  const wide = ctx.measureText(text).width;
  const y = (c.y / 100) * height;
  if (c.style === "box") {
    ctx.fillStyle = "rgba(0,0,0,0.72)";
    ctx.beginPath();
    ctx.roundRect((width - wide) / 2 - size * 0.4, y - size * 0.75, wide + size * 0.8, size * 1.5, size * 0.2);
    ctx.fill();
  }
  ctx.textAlign = "left";
  ctx.lineJoin = "round";
  ctx.lineWidth = size * 0.18;
  ctx.strokeStyle = "#000000";
  const space = ctx.measureText(" ").width;
  let x = (width - wide) / 2;
  if (c.style === "highlight") ctx.strokeText(text, x, y);
  if (c.style === "shadow") shadow(ctx, size);
  line.words.forEach((w, i) => {
    ctx.fillStyle = c.style === "highlight" && i === spoken ? c.color : "#ffffff";
    ctx.fillText(w.text, x, y);
    x += ctx.measureText(w.text).width + space;
  });
}

export function drawText(ctx: CanvasRenderingContext2D, state: TextState, captions: Captions, width: number, height: number) {
  for (const { title, level } of state.titles) {
    ctx.save();
    drawTitle(ctx, title, level, width, height);
    ctx.restore();
  }
  if (state.caption) {
    ctx.save();
    drawCaption(ctx, captions, state.caption.line, state.caption.spoken, width, height);
    ctx.restore();
  }
}

/** Runs of frames that show the same text: each distinct picture once, then [picture, frames]. */
export function textRuns(p: Project, frames: number, fps: number) {
  const lines = textLines(p);
  const states: TextState[] = [];
  const known = new Map<string, number>();
  const runs: [number, number][] = [];
  for (let f = 0; f < frames; f++) {
    const state = textAt(p.titles, lines, (f + 0.5) / fps);
    // A highlighted word only matters in that style, so do not redraw the others for it.
    if (state.caption && p.captions.style !== "highlight") state.caption.spoken = 0;
    const key = JSON.stringify(state);
    let index = known.get(key);
    if (index === undefined) {
      index = states.push(state) - 1;
      known.set(key, index);
    }
    const last = runs.at(-1);
    if (last?.[0] === index) last[1]++;
    else runs.push([index, 1]);
  }
  const blank = states.every((s) => !s.titles.length && !s.caption);
  return blank ? { states: [], runs: [] } : { states, runs };
}
