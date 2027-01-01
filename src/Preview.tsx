import { Maximize, Pause, Play, SkipBack, SkipForward, StepBack, StepForward } from "lucide-react";
import { type CSSProperties, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Keyed } from "./Keyed";
import { CORNER, mediaUrl } from "./backend";
import { clock, useTime } from "./clock";
import { useArtist } from "./graphics";
import {
  type AudioItem, type Clip, type Media, type Overlay, type Project, type Transition, SIZES, clamp, clipAt, clipLength, colorCss,
  formatTime, framing, place, setTitle, totalLength,
} from "./project";
import { drawText, textAt, textLines, titleBox } from "./titles";
import { IconButton, drag } from "./ui";

/** Anything that plays: main clips, overlays and audio. */
interface Layer { kind: "clip" | "overlay" | "audio"; item: Clip | Overlay | AudioItem; media: Media; start: number; end: number; overlap: number; next: Layer | null }

/** Files load this many seconds before they are needed, so cuts play without a gap. */
const PRELOAD = 4;

function layersOf(p: Project): Layer[] {
  const media = new Map(p.media.map((m) => [m.id, m]));
  const main = place(p.clips).map(({ clip, start, end, overlap }): Layer =>
    ({ kind: "clip", item: clip, media: media.get(clip.mediaId)!, start, end, overlap, next: null }));
  main.forEach((l, i) => { l.next = main[i + 1] ?? null; });
  const free = (kind: "overlay" | "audio", item: Overlay | AudioItem): Layer =>
    ({ kind, item, media: media.get(item.mediaId)!, start: item.start, end: item.start + clipLength(item), overlap: 0, next: null });
  return [...main, ...p.overlays.map((o) => free("overlay", o)), ...p.audio.map((a) => free("audio", a))];
}

const fadeLevel = ({ item, start, end }: Layer, t: number) =>
  Math.min(item.fadeIn ? clamp((t - start) / item.fadeIn, 0, 1) : 1, item.fadeOut ? clamp((end - t) / item.fadeOut, 0, 1) : 1);

/** Styles that match FFmpeg's xfade. `t` runs from 0 to 1. */
function transitionStyle(kind: Transition, t: number, incoming: boolean): CSSProperties {
  switch (kind) {
    case "fade": return incoming ? { opacity: t } : {};
    case "fadeblack": return { opacity: incoming ? clamp(t * 2 - 1, 0, 1) : clamp(1 - t * 2, 0, 1) };
    case "wipeleft": return incoming ? { clipPath: `inset(0 0 0 ${(1 - t) * 100}%)` } : {};
    case "wiperight": return incoming ? { clipPath: `inset(0 ${(1 - t) * 100}% 0 0)` } : {};
    case "slideup": return { transform: `translateY(${(incoming ? 1 - t : -t) * 100}%)` };
    case "slidedown": return { transform: `translateY(${(incoming ? t - 1 : t) * 100}%)` };
    case "slideleft": return { transform: `translateX(${(incoming ? 1 - t : -t) * 100}%)` };
    case "slideright": return { transform: `translateX(${(incoming ? t - 1 : t) * 100}%)` };
    case "circleopen": return incoming ? { clipPath: `circle(${t * 75}% at center)` } : {};
    default: return {};
  }
}

interface Props {
  project: Project;
  playing: boolean;
  setPlaying: (playing: boolean) => void;
  selected: string | null;
  select: (id: string | null) => void;
  edit: (change: (p: Project) => void, key?: string) => void;
}

export function Preview({ project, playing, setPlaying, selected, select, edit }: Props) {
  const slots = useRef(new Map<string, HTMLElement>());
  const stage = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ width: 0, height: 0 });
  const [failed, setFailed] = useState<Record<string, string>>({});
  const [w, h] = SIZES[project.aspect];
  const layers = useMemo(() => layersOf(project), [project]);
  const total = totalLength(project);

  // Only layers near the playhead exist in the page. This changes rarely, so playback stays cheap.
  const near = useSyncExternalStore(clock.subscribe, () =>
    layers.filter((l) => l.start - PRELOAD <= clock.time && l.end + 0.5 >= clock.time).map((l) => l.item.id).join());
  const mounted = useMemo(() => { const ids = new Set(near.split(",")); return layers.filter((l) => ids.has(l.item.id)); }, [layers, near]);

  useEffect(() => {
    const observer = new ResizeObserver(([e]) => {
      const scale = Math.min(e.contentRect.width / w, e.contentRect.height / h);
      setBox({ width: Math.floor(w * scale), height: Math.floor(h * scale) });
    });
    observer.observe(stage.current!);
    return () => observer.disconnect();
  }, [w, h]);

  useLayoutEffect(() => {
    let seen = clock.seeks;
    const player = (l: Layer) => slots.current.get(l.item.id)?.querySelector<HTMLMediaElement>("video, audio") ?? null;

    /** Makes one layer look and sound right for the current time. */
    const sync = (l: Layer, leads: boolean, jumped: boolean) => {
      const slot = slots.current.get(l.item.id);
      if (!slot) return;
      const t = clock.time;
      // The last frame stays up when the playhead rests at the very end.
      const atEnd = l.kind === "clip" && !l.next && t >= l.end - 1e-3;
      const on = atEnd || (t >= l.start - 1e-6 && t < l.end - 1e-6);
      const level = fadeLevel(l, Math.min(t, l.end));
      let loudness = level * l.item.volume;
      slot.style.visibility = on ? "visible" : "hidden";

      if (l.kind === "clip") {
        const clip = l.item as Clip;
        const style: CSSProperties = { opacity: 1, clipPath: "none", transform: "none" };
        if (l.overlap && t < l.start + l.overlap) {
          const part = clamp((t - l.start) / l.overlap, 0, 1);
          Object.assign(style, transitionStyle(clip.transition, part, true));
          loudness *= part;
        } else if (l.next?.overlap && t >= l.next.start) {
          const part = clamp((t - l.next.start) / l.next.overlap, 0, 1);
          Object.assign(style, transitionStyle((l.next.item as Clip).transition, part, false));
          loudness *= 1 - part;
        }
        Object.assign(slot.style, style, { opacity: String(style.opacity) });
        const inner = slot.firstElementChild as HTMLElement;
        const part = clamp((t - l.start) / (l.end - l.start), 0, 1);
        const push = clip.motion === "none" ? 0 : 0.15 * (clip.motion === "in" ? part : 1 - part);
        inner.style.opacity = String(level);
        inner.style.transform = `scale(${clip.zoom * (1 + push)})`;
      } else if (l.kind === "overlay") {
        (slot.firstElementChild as HTMLElement).style.opacity = String(level * (l.item as Overlay).opacity);
      }

      const el = player(l);
      if (!el) return;
      const speed = "speed" in l.item ? l.item.speed : 1;
      const target = clamp(l.item.in + (t - l.start) * speed, l.item.in, l.item.out);
      el.volume = clamp(loudness, 0, 1);
      el.muted = loudness === 0;
      if (el.playbackRate !== speed) el.playbackRate = speed;
      const run = playing && on && !atEnd;
      // The leading clip sets the clock, so it only moves when the user jumps.
      const slack = !run || jumped ? 0.03 : leads ? Infinity : 0.25;
      if (!el.seeking && Math.abs(el.currentTime - target) > slack) el.currentTime = target;
      if (run && el.paused && !el.error) el.play().catch(() => {});
      else if (!run && !el.paused) el.pause();
    };

    const syncAll = (jumped: boolean) => {
      const lead = clipAt(project.clips, clock.time)?.clip.id;
      for (const l of mounted) sync(l, l.item.id === lead, jumped);
    };
    syncAll(true);
    if (!playing) return clock.subscribe(() => syncAll(true));

    let frame = 0;
    let before = performance.now();
    const tick = (now: number) => {
      const elapsed = Math.min(0.1, (now - before) / 1000);
      before = now;
      const jumped = seen !== clock.seeks;
      seen = clock.seeks;
      const lead = mounted.findLast((l) => l.kind === "clip" && l.start <= clock.time + 1e-6);
      const el = lead && player(lead);
      if (!jumped && lead) {
        if (!el || el.error) clock.advance(Math.min(total, clock.time + elapsed));
        else if (!el.paused && !el.seeking) {
          const done = el.ended || el.currentTime >= lead.item.out - 0.01;
          const t = lead.start + (el.currentTime - lead.item.in) / (lead.item as Clip).speed;
          clock.advance(done ? lead.end : Math.min(lead.end, Math.max(clock.time, t)));
        }
      }
      if (clock.time >= total - 1e-3) {
        clock.advance(total);
        setPlaying(false);
        return;
      }
      syncAll(jumped);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      slots.current.forEach((s) => s.querySelector<HTMLMediaElement>("video, audio")?.pause());
    };
  }, [project, mounted, playing, setPlaying, total, box]);

  const source = (l: Layer, style: CSSProperties = {}) => {
    if (l.media.kind === "graphic") {
      return <GraphicView layer={l} all={project.media} width={box.width} style={style} onFail={() => setFailed((f) => ({ ...f, [l.media.id]: l.media.name }))} />;
    }
    const onError = () => setFailed((f) => ({ ...f, [l.media.id]: l.media.name }));
    if ((l.item as Clip).key) return <Keyed key="keyed" media={l.media} clip={l.item as Clip} style={style} onError={onError} />;
    const props = { src: mediaUrl(l.media.path), style, onError };
    return l.media.kind === "image" ? <img {...props} alt="" draggable={false} /> : <video {...props} preload="auto" playsInline />;
  };
  /** The turned and cropped picture. `k` is screen pixels for each source pixel. */
  const framed = (l: Layer, c: Clip, k: number, mask: Overlay["mask"] = "none") => {
    const { full, seen } = framing(c, l.media);
    const [fw, fh, w, h] = [...full, ...seen].map((n) => n * k);
    const sideways = c.rotate % 180 !== 0;
    const short = Math.min(w, h);
    return (
      <div className="crop" style={{ width: w, height: h, clipPath: { none: undefined, rounded: `inset(0 round ${short * CORNER}px)`, circle: `circle(${short / 2}px)` }[mask] }}>
        {source(l, {
          left: fw / 2 - c.cropLeft * fw, top: fh / 2 - c.cropTop * fh, width: sideways ? fh : fw, height: sideways ? fw : fh, objectFit: "fill",
          transform: `translate(-50%, -50%) ${c.flip ? "scaleX(-1)" : ""} rotate(${c.rotate}deg)`,
          filter: `${colorCss(c)} ${c.blur ? `blur(${(c.blur / 100) * box.height}px)` : ""}`,
        })}
      </div>
    );
  };
  const ref = (id: string) => (el: HTMLElement | null) => { if (el) slots.current.set(id, el); else slots.current.delete(id); };

  const broken = mounted.find((l) => failed[l.media.id]);
  return (
    <section className="preview" aria-label="Preview">
      <div className="stage" ref={stage} onPointerDown={() => select(null)}>
        <div className="frame" style={box}>
          {mounted.map((l) => {
            const { item } = l;
            if (l.kind === "audio") return <div key={item.id} ref={ref(item.id)}><audio src={mediaUrl(l.media.path)} preload="auto" /></div>;
            if (l.kind === "clip") {
              const c = item as Clip;
              const origin = `${50 * (1 + c.panX)}% ${50 * (1 + c.panY)}%`;
              const { seen } = framing(c, l.media);
              const k = (project.fit === "cover" ? Math.max : Math.min)(box.width / seen[0], box.height / seen[1]);
              return (
                <div key={c.id} className="slot" ref={ref(c.id)}>
                  <div className="picture" style={{ transformOrigin: origin }}>{framed(l, c, k)}</div>
                </div>
              );
            }
            const o = item as Overlay;
            const width = (o.scale / 100) * box.width;
            const { seen } = framing(o, l.media);
            const height = (width * seen[1]) / seen[0];
            return (
              <div
                key={o.id} className={`overlay${selected === o.id ? " selected" : ""}`} ref={ref(o.id)}
                style={{ left: `${o.x}%`, top: `${o.y}%`, width, height }}
                onPointerDown={(e) => {
                  select(o.id);
                  drag(e, (dx, dy) => edit((p) => {
                    const target = p.overlays.find((x) => x.id === o.id)!;
                    target.x = clamp(o.x + (dx / box.width) * 100, 0, 100);
                    target.y = clamp(o.y + (dy / box.height) * 100, 0, 100);
                  }, `place-${o.id}`), () => {});
                }}
              >
                <div className="picture">{framed(l, o, width / seen[0], o.mask)}</div>
              </div>
            );
          })}
          <Text project={project} selected={selected} select={select} edit={edit} {...box} />
          {broken && <p className="frame-note">{broken.media.name} can't play in the preview.{broken.media.kind !== "graphic" && " If the file is still there, it will export normally."}</p>}
          {!project.clips.length && <p className="frame-note">Import a video to begin. Drop files anywhere in this window.</p>}
        </div>
      </div>
      <Transport total={total} playing={playing} setPlaying={setPlaying} project={project} stage={stage} />
    </section>
  );
}

function GraphicView({ layer, all, width, style, onFail }:
  { layer: Layer; all: Media[]; width: number; style: CSSProperties; onFail: () => void }) {
  const { media, item, start, end } = layer;
  const { canvas, artist } = useArtist(media, all, onFail);
  const pixels = Math.max(2, Math.min(media.width, Math.round(width * window.devicePixelRatio)));
  const speed = (item as Clip).speed;
  useEffect(() => {
    if (!artist) return;
    let live = true;
    let busy = false;
    let shown = -1;
    const draw = () => {
      if (!live || busy || clock.time < start - 0.1 || clock.time > end + 0.1) return;
      const time = clamp(item.in + (clock.time - start) * speed, item.in, item.out);
      if (time === shown) return;
      busy = true;
      shown = time;
      artist.bitmap(time, pixels, Math.round((pixels * media.height) / media.width)).then((bitmap) => {
        if (live) canvas.current?.getContext("bitmaprenderer")!.transferFromImageBitmap(bitmap);
        busy = false;
        // Catch up if the playhead moved while this frame was being drawn.
        draw();
      }, () => { if (live) onFail(); });
    };
    draw();
    const stop = clock.subscribe(draw);
    return () => { live = false; stop(); };
  }, [artist, item.in, item.out, speed, start, end, pixels, media]);
  return <canvas ref={canvas} style={style} />;
}

function Text({ project, selected, select, edit, width, height }:
  Pick<Props, "project" | "selected" | "select" | "edit"> & { width: number; height: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const time = useTime();
  const lines = useMemo(() => textLines(project), [project]);
  const state = textAt(project.titles, lines, time);
  const key = JSON.stringify(state);
  useEffect(() => {
    const el = canvas.current!;
    el.width = width * window.devicePixelRatio;
    el.height = height * window.devicePixelRatio;
    drawText(el.getContext("2d")!, JSON.parse(key), project.captions, el.width, el.height);
  }, [key, project.captions, width, height]);
  return (
    <>
      <canvas className="text" ref={canvas} />
      {width > 0 && state.titles.map(({ title }) => (
        <div
          key={title.id} className={`title-handle${selected === title.id ? " selected" : ""}`}
          style={{ left: `${title.x}%`, top: `${title.y}%`, ...titleBox(title, width, height) }}
          onPointerDown={(e) => {
            select(title.id);
            drag(e, (dx, dy) => edit((p) =>
              setTitle(p, title.id, { x: title.x + (dx / width) * 100, y: title.y + (dy / height) * 100 }), `place-${title.id}`), () => {});
          }}
        />
      ))}
    </>
  );
}

function Transport({ total, playing, setPlaying, project, stage }:
  { total: number; stage: React.RefObject<HTMLDivElement | null> } & Pick<Props, "playing" | "setPlaying" | "project">) {
  const time = useTime();
  const cuts = () => [0, ...place(project.clips).map((c) => c.end)];
  const jump = (to: number) => clock.seek(clamp(to, 0, total));
  return (
    <div className="transport">
      <span className="timecode"><b>{formatTime(Math.min(time, total))}</b> / {formatTime(total)}</span>
      <div>
        <IconButton icon={SkipBack} label="Previous cut" onClick={() => jump(cuts().findLast((c) => c < time - 0.05) ?? 0)} />
        <IconButton icon={StepBack} label="Back one frame" onClick={() => jump(time - 1 / 30)} />
        <button className="play" disabled={!total} aria-label={playing ? "Pause" : "Play"} title="Space" onClick={() => {
          if (!playing && clock.time >= total - 0.01) clock.seek(0);
          setPlaying(!playing);
        }}>{playing ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}</button>
        <IconButton icon={StepForward} label="Forward one frame" onClick={() => jump(time + 1 / 30)} />
        <IconButton icon={SkipForward} label="Next cut" onClick={() => jump(cuts().find((c) => c > time + 0.05) ?? total)} />
      </div>
      <IconButton icon={Maximize} label="Full screen" onClick={() => { stage.current?.requestFullscreen?.().catch(() => {}); }} />
    </div>
  );
}
