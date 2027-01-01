import { ArrowLeftToLine, ArrowRightToLine, Captions as CaptionsIcon, Copy, Film, Layers, MousePointer2, Music, Redo2, Scissors, SquareSplitHorizontal, Trash2, Type, Undo2, ZoomIn, ZoomOut } from "lucide-react";
import { type PointerEvent as Press, type ReactNode, memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useArtwork } from "./backend";
import { clock, useTime } from "./clock";
import {
  type AudioItem, type Clip, type Item, type Media, type Overlay, type Project, MIN_CLIP, captionLines, clamp, clipLength, cutAt, findItem,
  formatTime, moveClips, place, rows, setTitle, sourceLength, totalLength, trim,
} from "./project";
import { IconButton, drag } from "./ui";

interface Props {
  project: Project;
  selected: string | null;
  select: (id: string | null) => void;
  edit: (change: (p: Project) => void, key?: string) => void;
  /** In cut mode, clicking a clip cuts it there. */
  cutting: boolean;
  setCutting: (on: boolean) => void;
  split: () => void;
  trimSide: (side: "start" | "end") => void;
  duplicate: () => void;
  remove: () => void;
  undo?: () => void;
  redo?: () => void;
}

const MAIN = 58;
const ROW = 30;
const GAP = 4;

const spanOf = (item: Overlay | AudioItem): [number, number] => [item.start, item.start + clipLength(item)];
/** Height of a track with one or more rows. */
const trackHeight = (lanes: number[], row = ROW) => Math.max(1, Math.max(0, ...lanes.map((l) => l + 1))) * (row + GAP) - GAP;

export function Timeline({ project, selected, select, edit, cutting, setCutting, split, trimSide, duplicate, remove, undo, redo }: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(800);
  const [zoom, setZoom] = useState(1);
  // A copy of the project with the edit in progress, shown while dragging.
  const [draft, setDraft] = useState<Project | null>(null);
  const [lifted, setLifted] = useState<{ id: string; dx: number } | null>(null);
  const [guide, setGuide] = useState<number | null>(null);

  useEffect(() => {
    const observer = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    observer.observe(scroller.current!);
    return () => observer.disconnect();
  }, []);

  const total = totalLength(project);
  const scale = ((width - 60) / Math.max(total, 5)) * zoom;
  const scaleBefore = useRef(scale);
  // Zoom around the playhead.
  useLayoutEffect(() => {
    scroller.current!.scrollLeft += clock.time * (scale - scaleBefore.current);
    scaleBefore.current = scale;
  }, [scale]);

  const view = draft ?? project;
  const media = useMemo(() => new Map(project.media.map((m) => [m.id, m])), [project.media]);
  const captions = useMemo(() => captionLines(view), [view]);
  const placed = place(view.clips);
  const lanes = {
    titles: rows(view.titles, (t) => [t.start, t.end]),
    overlays: rows(view.overlays, spanOf),
    audio: rows(view.audio, spanOf),
  };

  const blade = useRef<HTMLDivElement>(null);
  /** Timeline seconds under the pointer. Cuts stick to the playhead when close. */
  const timeAt = (e: Press) => {
    const time = (e.clientX - blade.current!.parentElement!.getBoundingClientRect().left) / scale;
    return Math.abs(time - clock.time) * scale < 6 ? clock.time : time;
  };
  const cut = (e: Press, id: string) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const time = timeAt(e);
    edit((p) => { cutAt(p, id, time); });
  };

  // --- Dragging ---

  const snap = (time: number, ignore: string) => {
    const marks = [0, clock.time];
    for (const c of place(project.clips)) if (c.clip.id !== ignore) marks.push(c.start, c.end);
    for (const o of [...project.overlays, ...project.audio]) if (o.id !== ignore) marks.push(...spanOf(o));
    for (const t of project.titles) if (t.id !== ignore) marks.push(t.start, t.end);
    const near = marks.reduce((a, b) => (Math.abs(b - time) < Math.abs(a - time) ? b : a));
    return Math.abs(near - time) * scale < 7 ? near : null;
  };

  const reshape = (e: Press, id: string, change: (p: Project, seconds: number) => number | null) => {
    select(id);
    let apply: ((p: Project) => void) | null = null;
    drag(e, (dx) => {
      const next = structuredClone(project);
      try {
        setGuide(change(next, dx / scale));
      } catch {
        return;
      }
      apply = (p) => { change(p, dx / scale); };
      setDraft(next);
    }, (moved) => {
      if (moved && apply) edit(apply);
      setDraft(null);
      setGuide(null);
    });
  };

  const trimEdge = (e: Press, id: string, edge: "start" | "end") => reshape(e, id, (p, seconds) => {
    const { kind, item } = findItem(p, id)!;
    if (kind === "title") {
      const t = item as { start: number; end: number };
      const mark = snap(t[edge] + seconds, id);
      const at = mark ?? t[edge] + seconds;
      setTitle(p, id, edge === "start" ? { start: clamp(at, 0, t.end - MIN_CLIP) } : { end: Math.max(at, t.start + MIN_CLIP) });
      return mark;
    }
    const piece = item as Clip | Overlay | AudioItem;
    const speed = "speed" in piece ? piece.speed : 1;
    const start = kind === "clip" ? place(p.clips).find((c) => c.clip.id === id)!.start : (piece as Overlay).start;
    const length = sourceLength(media.get(piece.mediaId)!);
    if (edge === "end") {
      const mark = snap(start + clipLength(piece) + seconds, id);
      const end = mark ?? start + clipLength(piece) + seconds;
      trim(p, id, piece.in, clamp(piece.in + (end - start) * speed, piece.in + MIN_CLIP, length));
      return mark;
    }
    const mark = kind === "clip" ? null : snap(start + seconds, id);
    const shift = (mark ?? start + seconds) - start;
    const from = clamp(piece.in + shift * speed, kind === "clip" ? 0 : Math.max(0, piece.in - start * speed), piece.out - MIN_CLIP);
    if (kind !== "clip") (piece as Overlay).start = start + (from - piece.in) / speed;
    trim(p, id, from, piece.out);
    return mark;
  });

  const slide = (e: Press, id: string) => reshape(e, id, (p, seconds) => {
    const item = findItem(p, id)!.item as Overlay & { end?: number };
    const length = item.end === undefined ? clipLength(item) : item.end - item.start;
    const to = Math.max(0, item.start + seconds);
    const left = snap(to, id);
    const right = left === null ? snap(to + length, id) : null;
    const start = Math.max(0, left ?? (right === null ? to : right - length));
    if (item.end === undefined) item.start = start;
    else setTitle(p, id, { start, end: start + length });
    return left ?? right;
  });

  const reorder = (e: Press, clip: Clip, start: number) => {
    select(clip.id);
    let dx = 0;
    drag(e, (x) => { dx = x; setLifted({ id: clip.id, dx }); }, (moved) => {
      setLifted(null);
      if (!moved) return;
      const centre = start + clipLength(clip) / 2 + dx / scale;
      edit((p) => {
        const others = place(p.clips).filter((c) => c.clip.id !== clip.id);
        moveClips(p, [clip.id], others.filter((c) => (c.start + c.end) / 2 < centre).length);
      });
    });
  };

  const scrub = (e: Press) => {
    const left = e.currentTarget.getBoundingClientRect().left;
    const x = e.clientX - left;
    clock.seek(clamp(x / scale, 0, total));
    drag(e, (dx) => clock.seek(clamp((x + dx) / scale, 0, total)), () => {});
  };

  // --- Drawing ---

  const block = (id: string, kind: string, name: string, start: number, end: number, top: number, height: number,
    grab: (e: Press) => void, body?: ReactNode, shift = 0) => (
    <div
      key={id} className={`block ${kind}${selected === id ? " selected" : ""}${shift ? " lifted" : ""}`}
      style={{ left: start * scale, width: Math.max(3, (end - start) * scale - 1), top, height, transform: shift ? `translateX(${shift}px)` : undefined }}
      role="button" tabIndex={0} aria-label={`${name}, ${formatTime(start)} to ${formatTime(end)}`} aria-pressed={selected === id}
      onPointerDown={(e) => (cutting ? cut(e, id) : grab(e))}
      onKeyDown={(e) => { if (e.key === "Enter") { select(id); clock.seek(start); } }}
    >
      {body}
      <span className="name">{name}</span>
      <i className="edge start" onPointerDown={(e) => trimEdge(e, id, "start")} />
      <i className="edge end" onPointerDown={(e) => trimEdge(e, id, "end")} />
    </div>
  );
  const nameOf = (item: Clip | AudioItem) => media.get(item.mediaId)!.name;

  const step = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600].find((s) => s * scale >= 70) ?? 1800;
  const length = Math.max(total + 2, (width - 1) / scale);
  const tracks: { name: string; icon: typeof Film; height: number; show: boolean; body: ReactNode }[] = [
    {
      name: "Titles", icon: Type, height: trackHeight(lanes.titles), show: view.titles.length > 0,
      body: view.titles.map((t, i) => block(t.id, "title", t.text.replace(/\n/g, " "), t.start, t.end, lanes.titles[i] * (ROW + GAP), ROW, (e) => slide(e, t.id))),
    },
    {
      name: "Captions", icon: CaptionsIcon, height: 20, show: view.captions.on && captions.length > 0,
      body: captions.map((c, i) => (
        <span key={i} className="caption" style={{ left: c.start * scale, width: Math.max(1, (c.end - c.start) * scale - 1) }}>
          {c.words.map((w) => w.text).join(" ")}
        </span>
      )),
    },
    {
      name: "Overlays", icon: Layers, height: trackHeight(lanes.overlays), show: view.overlays.length > 0,
      body: view.overlays.map((o, i) => block(o.id, "overlay-clip", nameOf(o), ...spanOf(o), lanes.overlays[i] * (ROW + GAP), ROW,
        (e) => slide(e, o.id), <Filmstrip media={media.get(o.mediaId)!} item={o} width={clipLength(o) * scale} height={ROW} />)),
    },
    {
      name: "Main video", icon: Film, height: MAIN, show: true,
      body: placed.map(({ clip, start, end, overlap }) => block(clip.id, "clip", nameOf(clip), start, end, 0, MAIN, (e) => reorder(e, clip, start), <>
        <Filmstrip media={media.get(clip.mediaId)!} item={clip} width={clipLength(clip) * scale} height={MAIN - 18} />
        {clip.volume > 0 && <Waveform media={media.get(clip.mediaId)!} item={clip} height={18} />}
        {overlap > 0 && <b className="transition" style={{ width: overlap * scale }} title="Transition" />}
      </>, lifted?.id === clip.id ? lifted.dx : 0)),
    },
    {
      name: "Audio", icon: Music, height: trackHeight(lanes.audio, 34), show: view.audio.length > 0,
      body: view.audio.map((a, i) => block(a.id, "audio-clip", nameOf(a), ...spanOf(a), lanes.audio[i] * (34 + GAP), 34,
        (e) => slide(e, a.id), <Waveform media={media.get(a.mediaId)!} item={a} height={34} />)),
    },
  ];
  const shown = tracks.filter((t) => t.show);
  const chosen = findItem(project, selected);

  return (
    <section className="timeline" aria-label="Timeline">
      <div className="tools">
        <IconButton icon={Undo2} label="Undo (⌘Z)" onClick={() => undo?.()} disabled={!undo} />
        <IconButton icon={Redo2} label="Redo (⇧⌘Z)" onClick={() => redo?.()} disabled={!redo} />
        <i />
        <button className="tool" aria-pressed={!cutting} title="Select and move (V)" onClick={() => setCutting(false)}><MousePointer2 size={15} />Select</button>
        <button className="tool" aria-pressed={cutting} title="Click a clip to cut it there (C)" onClick={() => setCutting(true)} disabled={!total}><Scissors size={15} />Cut</button>
        <i />
        <button className="tool" title="Cut the clip at the playhead (S)" onClick={split} disabled={!total}><SquareSplitHorizontal size={15} />Split at playhead</button>
        <IconButton icon={ArrowLeftToLine} label="Remove everything before the playhead in this clip (Q)" onClick={() => trimSide("start")} disabled={!total} />
        <IconButton icon={ArrowRightToLine} label="Remove everything after the playhead in this clip (W)" onClick={() => trimSide("end")} disabled={!total} />
        <i />
        <IconButton icon={Copy} label="Duplicate (⌘D)" onClick={duplicate} disabled={!chosen} />
        <IconButton icon={Trash2} label="Delete (⌫)" onClick={remove} disabled={!chosen} />
        <span className="gap" />
        <IconButton icon={ZoomOut} label="Zoom out" onClick={() => setZoom((z) => Math.max(1, z / 1.5))} disabled={zoom <= 1} />
        <input type="range" aria-label="Timeline zoom" min={0} max={Math.log(60)} step={0.01} value={Math.log(zoom)}
          style={{ "--fill": `${(Math.log(zoom) / Math.log(60)) * 100}%` } as React.CSSProperties}
          onChange={(e) => setZoom(Math.exp(Number(e.target.value)))} />
        <IconButton icon={ZoomIn} label="Zoom in" onClick={() => setZoom((z) => Math.min(60, z * 1.5))} disabled={zoom >= 60} />
      </div>
      <div className="tracks">
        <div className="gutter" aria-hidden>
          {shown.map(({ name, icon: Icon, height }) => <div key={name} className={`track-${name.toLowerCase().split(" ")[0]}`} style={{ height }} title={name}><Icon size={15} strokeWidth={1.75} /></div>)}
        </div>
        <div
          className="scroller" ref={scroller}
          onWheel={(e) => { if (e.ctrlKey || e.metaKey) setZoom((z) => clamp(z * Math.exp(-e.deltaY / 200), 1, 60)); }}
        >
          <div
            className={`content${cutting ? " cutting" : ""}`} style={{ width: length * scale }} onPointerDown={() => { if (!cutting) select(null); }}
            onPointerMove={cutting ? (e) => { blade.current!.style.transform = `translateX(${timeAt(e) * scale}px)`; } : undefined}
          >
            <div className="blade" ref={blade} />
            <div className="ruler" onPointerDown={scrub}>
              {Array.from({ length: Math.ceil(length / step) }, (_, i) => (
                <span key={i} style={{ left: i * step * scale }}>{formatTime(i * step).replace(/\.0$/, "")}</span>
              ))}
            </div>
            {shown.map((t) => <div key={t.name} className="track" style={{ height: t.height }}>{t.body}</div>)}
            {!project.clips.length && <p className="empty">Your clips appear here in the order they play.</p>}
            {guide !== null && <div className="guide" style={{ left: guide * scale }} />}
            <Playhead scale={scale} scroller={scroller} />
          </div>
        </div>
      </div>
    </section>
  );
}

function Playhead({ scale, scroller }: { scale: number; scroller: React.RefObject<HTMLDivElement | null> }) {
  const x = useTime() * scale;
  useEffect(() => {
    const el = scroller.current!;
    if (x < el.scrollLeft) el.scrollLeft = x - 20;
    else if (x > el.scrollLeft + el.clientWidth - 20) el.scrollLeft = x - el.clientWidth * 0.2;
  }, [x, scroller]);
  return <div className="playhead" style={{ transform: `translateX(${x}px)` }} />;
}

type Piece = Pick<Item & Clip, "in" | "out">;

const Filmstrip = memo(function Filmstrip({ media, item, width, height }: { media: Media; item: Piece; width: number; height: number }) {
  const art = useArtwork(media);
  const still = media.kind === "image" || media.kind === "graphic";
  const strip = still ? media.poster : art?.strip;
  if (!strip) return null;
  const tile = Math.max(8, height * (media.width / media.height || 1.78));
  return (
    <div className="filmstrip" style={{ height }}>
      {Array.from({ length: Math.min(600, Math.ceil(width / tile)) }, (_, i) => {
        const time = item.in + ((i * tile) / width) * (item.out - item.in);
        const frame = clamp(Math.floor((time / media.duration) * 20), 0, 19);
        return <i key={i} style={{
          width: tile, backgroundImage: `url("${strip}")`,
          ...(still ? { backgroundSize: "cover" } : { backgroundSize: "2000% 100%", backgroundPosition: `${(frame / 19) * 100}% 0` }),
        }} />;
      })}
    </div>
  );
});

const Waveform = memo(function Waveform({ media, item, height }: { media: Media; item: Piece; height: number }) {
  const peaks = useArtwork(media)?.peaks;
  const { in: from, out: to } = item;
  const path = useMemo(() => {
    if (!peaks?.length) return "";
    const [a, b] = [Math.floor(from * 20), Math.max(Math.ceil(to * 20), Math.floor(from * 20) + 1)];
    const size = Math.max(1, Math.ceil((b - a) / 1200));
    const tops: string[] = [];
    for (let i = a; i < b; i += size) {
      const peak = Math.max(0, ...peaks.slice(i, i + size));
      tops.push(`L${(i - a) / (b - a)} ${1 - Math.min(1, peak)}`);
    }
    return `M0 1${tops.join("")}L1 1Z`;
  }, [peaks, from, to]);
  return (
    <svg className="waveform" viewBox="0 0 1 1" preserveAspectRatio="none" style={{ height }} aria-hidden>
      <path d={path} />
    </svg>
  );
});
