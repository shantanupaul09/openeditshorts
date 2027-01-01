import { AudioLines, Blend, Shapes, Captions as CaptionsIcon, Clapperboard, Palette, Plus, SlidersHorizontal, Type, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Inspector } from "./Inspector";
import { MotionTab } from "./Motion";
import { type Language, speechLanguages, transcribe } from "./backend";
import { clock } from "./clock";
import {
  CAPTION_STYLES, type Clip, LOOKS, type Look, type Media, type Project, TITLE_DEFAULTS, TRANSITIONS, type Title, type Transition, addAudio,
  addClip, addFullOverlay, addOverlay, addTitle, clipAt, colorCss, correctWords, cutRange, findItem, formatTime, place, removeMedia, sentences, setClip,
  totalLength,
} from "./project";
import type { Recipe } from "./recipes";
import { drawText } from "./titles";
import { Choice, Slider, Switch, message } from "./ui";

type Props = Parameters<typeof Inspector>[0] & {
  tab: Tab;
  setTab: (tab: Tab) => void;
  /** Selects an item and opens it in the Edit panel. */
  open: (id: string) => void;
  pickRecipe: (r: Recipe) => void;
}

const TABS = {
  media: ["Media", Clapperboard], edit: ["Edit", SlidersHorizontal], motion: ["Motion", Shapes], titles: ["Titles", Type], captions: ["Captions", CaptionsIcon],
  transitions: ["Transitions", Blend], looks: ["Looks", Palette],
} as const;
export type Tab = keyof typeof TABS;

export function Library(props: Props) {
  const { tab, setTab } = props;
  const Body = { media: MediaTab, edit: Inspector, motion: MotionTab, titles: TitlesTab, captions: CaptionsTab, transitions: TransitionsTab, looks: LooksTab }[tab];
  return (
    <div className={`library tint-${tab}`}>
      <nav aria-label="Library">
        {(Object.keys(TABS) as Tab[]).map((id) => {
          const [name, Icon] = TABS[id];
          return <button key={id} className={`tint-${id}`} aria-pressed={tab === id} onClick={() => setTab(id)}><Icon size={19} strokeWidth={1.6} />{name}</button>;
        })}
      </nav>
      <section key={tab} className={tab === "edit" ? "flush" : ""} aria-label={TABS[tab][0]}><Body {...props} /></section>
    </div>
  );
}

function MediaTab({ project, edit, select, importMedia }: Props) {
  const used = (m: Media) => [...project.clips, ...project.overlays, ...project.audio].some((c) => c.mediaId === m.id)
    || project.media.some((g) => g.graphic?.images.includes(m.id));
  const insert = (m: Media) => edit((p) => {
    // After the clip under the playhead, or at the end.
    const at = clipAt(p.clips, clock.time);
    const clip = addClip(p, m.id, 0, m.duration, at && clock.time < totalLength(p) - 0.05 ? at.index + 1 : undefined);
    select(clip.id);
  });
  return (
    <>
      <header><h2>Media</h2><button className="with-icon" onClick={importMedia}><Plus size={15} />Import</button></header>
      {!project.media.length && <p className="hint">Drop videos, photos or music anywhere in this window.</p>}
      <ul className="media">
        {project.media.map((m) => (
          <li key={m.id}>
            <div className={`thumb ${m.kind}`}>
              {m.poster ? <img src={m.poster} alt="" /> : <AudioLines size={26} strokeWidth={1.4} />}
              {m.kind !== "image" && <span>{formatTime(m.duration)}</span>}
              {!used(m) && <button aria-label={`Remove ${m.name}`} title="Remove from project" onClick={() => edit((p) => removeMedia(p, m.id))}><X size={13} /></button>}
            </div>
            <strong title={m.name}>{m.name}</strong>
            <div className="pair">
              {m.kind === "audio"
                ? <button onClick={() => edit((p) => select(addAudio(p, m.id, clock.time).id))}>Add at playhead</button>
                : <>
                  <button onClick={() => insert(m)}>Add</button>
                  <button title="Place on top of the main video, at the playhead" disabled={!project.clips.length}
                    onClick={() => edit((p) => select((m.kind === "graphic" ? addFullOverlay : addOverlay)(p, m.id, clock.time).id))}>Overlay</button>
                </>}
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

const PRESETS: [string, Partial<Title>][] = [
  ["Big opener", { text: "Big opener", font: "poster", size: 18, style: "shadow", animation: "pop" }],
  ["Simple title", { text: "Simple title", size: 10 }],
  ["Name tag", { text: "Your name", size: 6, x: 22, y: 84, style: "box", color: "#ffffff", animation: "rise" }],
  ["Callout", { text: "Look at this", size: 8, style: "box", color: "#f5c83b", animation: "pop" }],
  ["Storybook", { text: "Once upon a time", font: "classic", size: 11, animation: "fade" }],
  ["Marker note", { text: "Wait for it", font: "marker", size: 12, style: "outline", color: "#ffe14d", animation: "pop" }],
];

function TitlesTab({ project, edit, open }: Props) {
  const add = (preset: Partial<Title>) => edit((p) => {
    const start = Math.min(clock.time, Math.max(0, totalLength(p) - 1));
    open(addTitle(p, { text: "Title", ...preset, start, end: Math.min(start + 3, Math.max(totalLength(p), start + 1)) }).id);
  });
  return (
    <>
      <header><h2>Titles</h2></header>
      <p className="hint">{project.clips.length ? "Choose one to add it at the playhead." : "Add a video first, then choose a title."}</p>
      <div className="grid">
        {PRESETS.map(([name, preset]) => (
          <button key={name} className="tile" disabled={!project.clips.length} onClick={() => add(preset)}>
            <Sample title={preset} />{name}
          </button>
        ))}
      </div>
    </>
  );
}

function Sample({ title }: { title: Partial<Title> }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const full = { ...TITLE_DEFAULTS, ...title, id: "", text: title.text!, start: 0, end: 1, x: 50, y: 50, size: title.size! * 1.9 };
    const ctx = canvas.current!.getContext("2d")!;
    ctx.clearRect(0, 0, 256, 144);
    drawText(ctx, { titles: [{ title: full, level: 1 }], caption: null }, {} as never, 256, 144);
  }, [title]);
  return <canvas ref={canvas} width={256} height={144} />;
}

function CaptionsTab({ project, edit, notify }: Props) {
  const [languages, setLanguages] = useState<Language[]>([]);
  const [language, setLanguage] = useState(() => localStorage.getItem("openeditshorts-language") ?? navigator.language);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState("");
  useEffect(() => {
    speechLanguages().then((list) => {
      list.sort((a, b) => Number(b.installed) - Number(a.installed) || a.name.localeCompare(b.name));
      setLanguages(list);
      setLanguage((l) => list.find((x) => x.id === l)?.id ?? list.find((x) => x.id.startsWith("en"))?.id ?? list[0]?.id ?? "");
    }, (e) => setProblem(message(e)));
  }, []);

  const heard = project.media.filter((m) => m.hasAudio && [...project.clips, ...project.audio].some((c) => c.mediaId === m.id && c.volume > 0));
  const spoken = heard.filter((m) => m.words);
  const run = async () => {
    localStorage.setItem("openeditshorts-language", language);
    try {
      for (const m of heard) {
        setBusy(m.name);
        const words = await transcribe(m.path, language);
        edit((p) => {
          const target = p.media.find((x) => x.id === m.id);
          if (target) target.words = words;
          p.captions.on = true;
        }, "transcribe");
        if (!words.length) notify(`No speech was found in ${m.name}.`);
      }
    } catch (e) {
      notify(message(e));
    } finally {
      setBusy("");
    }
  };
  const set = (patch: Partial<Project["captions"]>, key?: string) => edit((p) => { Object.assign(p.captions, patch); }, key && `captions-${key}`);
  const { captions } = project;

  return (
    <>
      <header><h2>Captions</h2></header>
      {problem ? <p className="hint">{problem}</p> : (
        <div className="stack">
          <label className="row"><span>Spoken language</span>
            <select value={language} onChange={(e) => setLanguage(e.target.value)}>
              {languages.map((l) => <option key={l.id} value={l.id}>{l.name}{l.installed ? "" : " (downloads once)"}</option>)}
            </select>
          </label>
          <button className={spoken.length ? "" : "primary"} onClick={run} disabled={Boolean(busy) || !heard.length || !language}>
            {busy ? `Listening to ${busy}…` : spoken.length ? "Transcribe again" : "Transcribe"}
          </button>
          {!spoken.length && <p className="hint">Your Mac turns the speech into text. The audio is not uploaded.</p>}
        </div>
      )}
      {spoken.length > 0 && (
        <div className="stack">
          <Switch label="Show captions" checked={captions.on} onChange={(on) => set({ on })} />
          <Choice label="Style" value={captions.style} options={CAPTION_STYLES} onChange={(style) => set({ style })} />
          {captions.style === "highlight" && (
            <label className="row"><span>Highlight color</span><input type="color" value={captions.color} onChange={(e) => set({ color: e.target.value }, "color")} /></label>
          )}
          <Slider label="Size" value={captions.size} min={3} max={12} step={0.5} reset={6} show={String} onChange={(size) => set({ size }, "size")} />
          <Slider label="Height in frame" value={100 - captions.y} min={5} max={95} step={1} reset={16} show={(n) => `${n}%`} onChange={(n) => set({ y: 100 - n }, "y")} />
          <Slider label="Words at a time" value={captions.words} min={1} max={10} step={1} reset={5} show={String} onChange={(n) => set({ words: n }, "words")} />
        </div>
      )}
      {spoken.map((m) => <Transcript key={m.id} media={m} project={project} edit={edit} />)}
    </>
  );
}

function Transcript({ media, project, edit }: { media: Media; project: Project; edit: Props["edit"] }) {
  const lines = useMemo(() => sentences(media.words!), [media.words]);
  const placed = place(project.clips).filter((c) => c.clip.mediaId === media.id);
  const where = (time: number) => placed.find((c) => time >= c.clip.in && time < c.clip.out);
  const shown = lines.filter((l) => placed.length === 0 || where((l.start + l.end) / 2));
  return (
    <div className="transcript">
      <h3>{media.name}</h3>
      {placed.length > 0 && <p className="hint">Correct any words here. Removing a line also cuts it from the video.</p>}
      {shown.map((l) => (
        <div key={`${l.from}-${l.text}`}>
          <button className="time" onClick={() => {
            const at = where(Math.max(l.start, where((l.start + l.end) / 2)?.clip.in ?? 0));
            if (at) clock.seek(at.start + (Math.max(l.start, at.clip.in) - at.clip.in) / at.clip.speed);
          }}>{formatTime(l.start)}</button>
          <p
            contentEditable suppressContentEditableWarning spellCheck={false} role="textbox" aria-label="Transcript line"
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }}
            onBlur={(e) => {
              const text = e.currentTarget.textContent!.trim();
              if (text !== l.text) edit((p) => correctWords(p, media.id, l.from, l.to, text));
            }}
          >{l.text}</p>
          {placed.length > 0 && (
            <button className="cut" aria-label={`Cut “${l.text}” from the video`} title="Cut from video" onClick={() => edit((p) => {
              for (const c of p.clips.filter((x) => x.mediaId === media.id)) cutRange(p, c.id, l.start, l.end);
            })}><X size={13} /></button>
          )}
        </div>
      ))}
    </div>
  );
}

/** The clip to change: the selected one, or the one under the playhead. */
function target(project: Project, selected: string | null) {
  const found = findItem(project, selected);
  if (found?.kind === "clip" || found?.kind === "overlay") return found.item as Clip;
  return clipAt(project.clips, clock.time)?.clip;
}

function TransitionsTab({ project, selected, edit, select }: Props) {
  const [all, setAll] = useState(false);
  const clip = project.clips.find((c) => c.id === selected);
  const apply = (transition: Transition) => edit((p) => {
    if (all) return p.clips.slice(1).forEach((c) => setClip(p, c.id, { transition }));
    // With nothing selected, use the cut nearest the playhead.
    const cuts = place(p.clips).slice(1);
    const near = cuts.find((c) => c.clip.id === selected)
      ?? cuts.sort((a, b) => Math.abs(a.start - clock.time) - Math.abs(b.start - clock.time))[0];
    setClip(p, near.clip.id, { transition });
    select(near.clip.id);
  });
  return (
    <>
      <header><h2>Transitions</h2></header>
      <p className="hint">{project.clips.length < 2 ? "Transitions join two clips. Add another clip, or split this one." : "Choose how the selected clip comes in. With nothing selected, this changes the cut nearest the playhead."}</p>
      {project.clips.length > 1 && <Switch label="Apply to every cut" checked={all} onChange={setAll} />}
      <div className="grid">
        {Object.entries(TRANSITIONS).map(([id, name]) => (
          <button key={id} className="tile" disabled={project.clips.length < 2} aria-pressed={clip?.transition === id} onClick={() => apply(id as Transition)}>
            <div className={`demo ${id}`}><i /><i /></div>{name}
          </button>
        ))}
      </div>
    </>
  );
}

function LooksTab({ project, selected, edit }: Props) {
  const [all, setAll] = useState(false);
  const clip = target(project, selected);
  const poster = project.media.find((m) => m.id === clip?.mediaId)?.poster;
  return (
    <>
      <header><h2>Looks</h2></header>
      <p className="hint">{clip ? "Choose a look for the selected clip, or the one under the playhead." : "Add a video to see it in each look."}</p>
      {project.clips.length > 1 && <Switch label="Apply to every clip" checked={all} onChange={setAll} />}
      <div className="grid">
        {Object.entries(LOOKS).map(([id, name]) => (
          <button key={id} className="tile" disabled={!clip} aria-pressed={clip?.look === id} onClick={() => edit((p) => {
            for (const c of all ? p.clips.map((x) => x.id) : [target(p, selected)!.id]) setClip(p, c, { look: id as Look });
          })}>
            <div className="look" style={{
              backgroundImage: poster ? `url("${poster}")` : undefined,
              filter: colorCss({ brightness: 1, contrast: 1, saturation: 1, look: id as Look }),
            }} />{name}
          </button>
        ))}
      </div>
    </>
  );
}
