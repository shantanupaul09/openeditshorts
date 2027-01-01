import { FlipHorizontal2, Pipette, Rewind, RotateCw, Snowflake } from "lucide-react";
import { type ReactNode, useState } from "react";
import { findBackground } from "./Keyed";
import { LABELS } from "./ai";
import { ChangeGraphic, type Studio } from "./Motion";
import { findSilence } from "./backend";
import {
  ANIMATIONS, type Adjustable, type Clip, FONTS, type Item, LIMITS, LOOKS, MASKS, MOTIONS, type Overlay, type Project, SIZES,
  TITLE_STYLES, TRANSITIONS, type Title, adjust, cutSilence, detachAudio, findItem, formatTime, putBehind, setClip, setTitle, totalLength,
} from "./project";
import { Choice, Segments, Slider, Switch, message } from "./ui";

interface Props {
  project: Project;
  selected: string | null;
  edit: (change: (p: Project) => void, key?: string) => void;
  notify: (text: string) => void;
  studio: Studio;
  select: (id: string | null) => void;
  importMedia: () => void;
  /** What a slow clip tool is doing, or "". */
  working: string;
  reverse: (id: string) => void;
  freeze: (id: string) => void;
}

const percent = (n: number) => `${Math.round(n * 100)}%`;
const seconds = (n: number) => (n ? `${n.toFixed(1)} s` : "Off");
const signed = (n: number) => (n ? `${n > 0 ? "+" : "−"}${Math.round(Math.abs(n) * 100)}` : "0");
const SHOW: Partial<Record<Adjustable, [reset: number, show: (n: number) => string, step?: number, max?: number]>> = {
  speed: [1, (n) => `${n.toFixed(2)}×`, 0.05], volume: [1, percent], fadeIn: [0, seconds, 0.1, 3], fadeOut: [0, seconds, 0.1, 3],
  brightness: [1, (n) => signed(n - 1)], contrast: [1, (n) => signed(n - 1)], saturation: [1, (n) => signed(n - 1)],
  blur: [0, (n) => (n ? n.toFixed(1) : "Off"), 0.1], zoom: [1, percent], panX: [0, signed], panY: [0, signed],
  scale: [40, (n) => `${Math.round(n)}%`, 1], opacity: [1, percent], size: [9, (n) => String(Math.round(n)), 1],
  keyRange: [0.12, percent], keySoftness: [0.06, percent], keySpill: [0.6, percent],
  cropLeft: [0, percent], cropRight: [0, percent], cropTop: [0, percent], cropBottom: [0, percent],
};

export function Inspector(props: Props) {
  const { project, selected, edit, notify, studio, working, reverse, freeze } = props;
  const found = findItem(project, selected);
  if (!found) return <Frame project={project} edit={edit} />;
  const { kind, item } = found;
  const { id } = item;

  const slide = (property: Adjustable) => {
    const [reset, show, step, max] = SHOW[property]!;
    return (
      <Slider
        key={property} label={LABELS[property]} value={(item as unknown as Record<string, number>)[property]} reset={reset} show={show}
        step={step} min={LIMITS[property][0]} max={max ?? LIMITS[property][1]}
        onChange={(v) => edit((p) => adjust(p, id, property, v), `${id}-${property}`)}
      />
    );
  };
  if (kind === "title") return <TitlePanel title={item as Title} edit={edit} slide={slide} />;

  const clip = item as Clip;
  const media = project.media.find((m) => m.id === clip.mediaId)!;
  const set = (patch: Parameters<typeof setClip>[2]) => edit((p) => setClip(p, id, patch));
  const sound = media.hasAudio && (
    <Group name="Sound">
      {slide("volume")}
      {slide("fadeIn")}
      {slide("fadeOut")}
      <Switch label="Reduce background noise" checked={clip.cleanAudio} onChange={(cleanAudio) => set({ cleanAudio })} />
      {clip.cleanAudio && <p className="hint">You will hear this in the exported video, not in the preview.</p>}
      {kind === "clip" && clip.volume > 0 && (
        <button onClick={() => edit((p) => { detachAudio(p, id); })}>Separate sound from video</button>
      )}
    </Group>
  );
  if (kind === "audio") return <Panel title={media.name} item={item}>{sound}</Panel>;

  return (
    <Panel title={media.name} item={item}>
      {media.kind === "graphic" && <ChangeGraphic key={id} media={media} studio={studio} />}
      {media.kind === "video" && (
        <Group name="Clip">
          <div className="pair">
            <button disabled={Boolean(working)} onClick={() => reverse(id)}><Rewind size={15} />Reverse</button>
            {kind === "clip" && <button disabled={Boolean(working)} title="Hold the frame under the playhead for 2 seconds" onClick={() => freeze(id)}><Snowflake size={15} />Freeze frame</button>}
          </div>
          {working && <p className="working" role="status"><i />{working}…</p>}
        </Group>
      )}
      {media.kind !== "graphic" && <Background {...props} clip={clip} onMain={kind === "clip"} slide={slide} />}
      {kind === "clip" && media.hasAudio && <Silence project={project} id={id} edit={edit} notify={notify} />}
      {kind === "overlay" && <Group name="Placement">{slide("scale")}{slide("opacity")}
        <Choice label="Shape" value={(item as Overlay).mask} options={MASKS} onChange={(mask) => set({ mask })} /></Group>}
      <Group name={kind === "clip" ? "Size and motion" : "Picture"}>
        {slide("speed")}
        {kind === "clip" && (
          <>
            {slide("zoom")}
            {(clip.zoom > 1 || clip.motion !== "none") && <>{slide("panX")}{slide("panY")}</>}
            <Choice label="Motion" value={clip.motion} options={MOTIONS} onChange={(motion) => set({ motion })} />
          </>
        )}
        <div className="pair">
          <button onClick={() => edit((p) => adjust(p, id, "rotate", (clip.rotate + 90) % 360))}><RotateCw size={15} />Rotate</button>
          <button aria-pressed={clip.flip} onClick={() => set({ flip: !clip.flip })}><FlipHorizontal2 size={15} />Flip</button>
        </div>
      </Group>
      <Group name="Crop">{(["cropLeft", "cropRight", "cropTop", "cropBottom"] as const).map(slide)}</Group>
      <Group name="Color">
        <Choice label="Look" value={clip.look} options={LOOKS} onChange={(look) => set({ look })} />
        {(["brightness", "contrast", "saturation", "blur"] as const).map(slide)}
      </Group>
      {sound}
      {!media.hasAudio && <Group name="Fades">{slide("fadeIn")}{slide("fadeOut")}</Group>}
      {kind === "clip" && project.clips[0].id !== id && (
        <Group name="Transition in">
          <Choice label="Style" value={clip.transition} options={TRANSITIONS} onChange={(transition) => set({ transition })} />
          {clip.transition !== "none" && (
            <Slider label="Length" value={clip.transitionSeconds} min={0.1} max={2} step={0.1} reset={0.5} show={seconds}
              onChange={(transitionSeconds) => edit((p) => setClip(p, id, { transitionSeconds }), `${id}-transition`)} />
          )}
        </Group>
      )}
    </Panel>
  );
}

function Panel({ title, item, children }: { title: string; item: Item; children: ReactNode }) {
  const detail = "in" in item ? `${formatTime(item.in)} to ${formatTime(item.out)} of the source` : "";
  return (
    <div className="inspector">
      <header><h2 title={title}>{title}</h2><p>{detail}</p></header>
      {children}
    </div>
  );
}
const Group = ({ name, children }: { name: string; children: ReactNode }) => <section><h3>{name}</h3>{children}</section>;

function Background({ project, edit, notify, select, importMedia, clip, onMain, slide }:
  Props & { clip: Clip; onMain: boolean; slide: (p: Adjustable) => ReactNode }) {
  const media = project.media.find((m) => m.id === clip.mediaId)!;
  const set = (key: string, merge?: string) => edit((p) => setClip(p, clip.id, { key }), merge);
  const detect = () => findBackground(media).then((c) => set(c), (e) => notify(message(e)));
  const others = project.media.filter((m) => m.id !== media.id && m.kind !== "audio");
  return (
    <Group name="Green screen">
      <Switch label="Remove background color" checked={Boolean(clip.key)} onChange={(on) => { if (on) detect(); else set(""); }} />
      {clip.key && (
        <>
          <div className="row"><label htmlFor="key-color">Color to remove</label>
            <span className="pair">
              <button className="icon" title="Find the color again" aria-label="Find the color again" onClick={detect}><Pipette size={15} /></button>
              <input id="key-color" type="color" value={clip.key} onChange={(e) => set(e.target.value, `${clip.id}-key`)} />
            </span>
          </div>
          {(["keyRange", "keySoftness", "keySpill"] as const).map(slide)}
          {onMain && (others.length ? (
            <label className="row"><span>Put behind it</span>
              <select value="" onChange={(e) => edit((p) => select(putBehind(p, clip.id, e.target.value).id))}>
                <option value="" disabled>Choose</option>
                {others.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
            </label>
          ) : <><p className="hint">Import a picture or video to put behind this clip.</p><button onClick={importMedia}>Import a background</button></>)}
        </>
      )}
    </Group>
  );
}

function Silence({ project, id, edit, notify }: Pick<Props, "project" | "edit" | "notify"> & { id: string }) {
  const [pause, setPause] = useState(0.5);
  const [busy, setBusy] = useState(false);
  const clip = project.clips.find((c) => c.id === id)!;
  const run = async () => {
    setBusy(true);
    try {
      const quiet = await findSilence(project.media.find((m) => m.id === clip.mediaId)!, pause);
      let saved = 0;
      edit((p) => {
        // The clip may have been deleted while the sound was being scanned.
        if (!p.clips.some((c) => c.id === id)) return;
        const before = totalLength(p);
        cutSilence(p, id, quiet);
        saved = before - totalLength(p);
        if (saved < 0.05) throw new Error("There are no pauses that long in this clip.");
      });
      if (saved >= 0.05) notify(`Cut ${saved.toFixed(1)} seconds of silence.`);
    } catch (e) {
      notify(message(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Group name="Silence">
      <Slider label="Shortest pause to cut" value={pause} min={0.3} max={2} step={0.1} reset={0.5} show={seconds} onChange={setPause} />
      <button onClick={run} disabled={busy}>{busy ? "Finding pauses…" : "Cut silences"}</button>
    </Group>
  );
}

function TitlePanel({ title, edit, slide }: { title: Title; edit: Props["edit"]; slide: (p: Adjustable) => ReactNode }) {
  const set = (patch: Partial<Title>, key?: string) => edit((p) => setTitle(p, title.id, patch), key && `${title.id}-${key}`);
  return (
    <div className="inspector">
      <header><h2>Title</h2><p>{formatTime(title.start)} to {formatTime(title.end)}</p></header>
      <section>
        <textarea rows={3} aria-label="Title text" value={title.text} onChange={(e) => set({ text: e.target.value }, "text")} />
        <Choice label="Font" value={title.font} options={FONTS} onChange={(font) => set({ font })} />
        <Choice label="Style" value={title.style} options={TITLE_STYLES} onChange={(style) => set({ style })} />
        <Choice label="Animation" value={title.animation} options={ANIMATIONS} onChange={(animation) => set({ animation })} />
        <label className="row"><span>Color</span><input type="color" value={title.color} onChange={(e) => set({ color: e.target.value }, "color")} /></label>
        {slide("size")}
        <button onClick={() => set({ x: 50, y: 50 })}>Center in frame</button>
        <p className="hint">Drag the title in the preview to move it.</p>
      </section>
    </div>
  );
}

const ASPECTS: [keyof typeof SIZES, string][] = [["16:9", "16:9"], ["9:16", "9:16"], ["1:1", "1:1"], ["4:5", "4:5"]];

function Frame({ project, edit }: Pick<Props, "project" | "edit">) {
  return (
    <div className="inspector">
      <header><h2>Video frame</h2><p>Select anything on the timeline to edit it.</p></header>
      <section>
        <div className="shapes" role="group" aria-label="Shape">
          {ASPECTS.map(([id, name]) => (
            <button key={id} aria-pressed={project.aspect === id} onClick={() => edit((p) => { p.aspect = id; })}>
              <i style={{ aspectRatio: id.replace(":", "/"), [SIZES[id][0] >= SIZES[id][1] ? "width" : "height"]: 30 }} />{name}
            </button>
          ))}
        </div>
        <Segments label="When a clip has a different shape" value={project.fit} options={[["contain", "Show all of it"], ["cover", "Fill the frame"]]}
          onChange={(fit) => edit((p) => { p.fit = fit; })} />
      </section>
    </div>
  );
}
