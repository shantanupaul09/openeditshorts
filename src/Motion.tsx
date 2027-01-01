import { ArrowLeft, Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Brief } from "./author";
import { clock } from "./clock";
import type { Media, Project } from "./project";
import { RECIPES, type Recipe } from "./recipes";
import { Segments, Slider } from "./ui";

/** Making motion graphics. Lives in App, so it carries on when panels change. */
export interface Studio {
  /** What is happening now, or null. */
  stage: string | null;
  make: (want: Brief, start: number) => void;
  change: (media: Media, request: string) => void;
  stop: () => void;
}

const GROUPS = ["Design styles", ...new Set(RECIPES.map((r) => r.group).filter((g) => g !== "Design styles"))];

export function MotionTab({ project, studio, pickRecipe }: { project: Project; studio: Studio; pickRecipe: (r: Recipe) => void }) {
  const [search, setSearch] = useState("");
  const [chosen, setChosen] = useState<Recipe | "free" | null>(null);
  if (chosen) return <MakeForm key={chosen === "free" ? "" : chosen.id} recipe={chosen === "free" ? null : chosen} project={project} studio={studio} back={() => setChosen(null)} />;

  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const found = RECIPES.filter((r) => words.every((w) => `${r.name} ${r.about} ${r.group}`.toLowerCase().includes(w)));
  return (
    <>
      <header><h2>Motion graphics</h2></header>
      {studio.stage && <Working studio={studio} />}
      <label className="search"><Search size={15} aria-hidden />
        <input type="search" placeholder={`Search ${RECIPES.length} styles`} aria-label="Search styles" value={search} onChange={(e) => setSearch(e.target.value)} />
      </label>
      {!words.length && <button onClick={() => setChosen("free")}>Describe your own</button>}
      {GROUPS.map((group) => {
        const list = found.filter((r) => r.group === group);
        return list.length > 0 && (
          <details key={group} open={words.length > 0 || group === GROUPS[0]}>
            <summary>{group}<span>{list.length}</span></summary>
            {group === "Editing" && <p className="hint">These guide the AI as it cuts your footage. Choose one, then say what you want.</p>}
            <ul className="recipes">
              {list.map((r) => (
                <li key={r.id}><button onClick={() => (r.kind === "edit" ? pickRecipe(r) : setChosen(r))}><strong>{r.name}</strong><span>{r.about}</span>{r.colors.length > 0 && <div className="swatches" aria-hidden>{r.colors.map((c) => <i key={c} style={{ background: c }} />)}</div>}</button></li>
              ))}
            </ul>
          </details>
        );
      })}
      {!found.length && <p className="hint">No styles match. Try a word such as paper, logo or sale.</p>}
    </>
  );
}

function Working({ studio }: { studio: Studio }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => { const timer = setInterval(() => setSeconds((s) => s + 1), 1000); return () => clearInterval(timer); }, []);
  return (
    <div className="making" role="status">
      <p className="working"><i />{studio.stage}, {seconds} s</p>
      <p className="hint">You can keep editing. It will appear on the timeline.</p>
      <button onClick={studio.stop}>Stop</button>
    </div>
  );
}

function MakeForm({ recipe, project, studio, back }: { recipe: Recipe | null; project: Project; studio: Studio; back: () => void }) {
  const [brief, setBrief] = useState("");
  const [seconds, setSeconds] = useState(6);
  const [onTop, setOnTop] = useState(Boolean(recipe?.onTop) && project.clips.length > 0);
  const [images, setImages] = useState<string[]>([]);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => field.current!.focus(), []);
  const pictures = project.media.filter((m) => m.kind === "image");
  return (
    <>
      <header><button className="with-icon back" onClick={back}><ArrowLeft size={15} />All styles</button></header>
      <div><h2>{recipe?.name ?? "Your own style"}</h2><p className="hint">{recipe?.about ?? "Say what it shows and how it should look."}</p></div>
      <label className="stack tight">What should it say or show?
        <textarea ref={field} rows={5} value={brief} onChange={(e) => setBrief(e.target.value)}
          placeholder="Opener for my bike channel. Title: Ride Further. Subtitle: 3 tips for longer rides." />
      </label>
      <div className="stack tight">Placement
        <Segments label="Placement" value={onTop ? "top" : "scene"} options={[["scene", "Its own scene"], ["top", "Over the video"]]}
          onChange={(v) => setOnTop(v === "top" && project.clips.length > 0)} />
      </div>
      <Slider label="Length" value={seconds} min={2} max={30} step={1} reset={6} show={(n) => `${n} s`} onChange={setSeconds} />
      {pictures.length > 0
        ? <div className="stack tight">Use these pictures
          <div className="pictures">
            {pictures.map((m) => (
              <button key={m.id} aria-pressed={images.includes(m.id)} title={m.name} aria-label={m.name}
                onClick={() => setImages((l) => (l.includes(m.id) ? l.filter((x) => x !== m.id) : [...l, m.id]))}><img src={m.poster!} alt="" /></button>
            ))}
          </div>
        </div>
        : <p className="hint">To use a logo or product photo, import it in Media first.</p>}
      {studio.stage ? <Working studio={studio} /> : (
        <button className="primary" disabled={!brief.trim()} onClick={() => studio.make({ brief: brief.trim(), style: recipe?.id ?? null, seconds, onTop, images }, clock.time)}>
          Make graphic
        </button>
      )}
      <p className="hint">The animation is drawn with shapes and type, so it does not look like filmed or 3D-rendered footage.</p>
    </>
  );
}

/** Shown in Properties for a selected graphic. */
export function ChangeGraphic({ media, studio }: { media: Media; studio: Studio }) {
  const [request, setRequest] = useState("");
  return (
    <section>
      <h3>Change this graphic</h3>
      <textarea rows={3} aria-label="What to change" placeholder="Make the title red and slow it down" value={request} onChange={(e) => setRequest(e.target.value)} />
      {studio.stage ? <Working studio={studio} /> : <button disabled={!request.trim()} onClick={() => { studio.change(media, request.trim()); setRequest(""); }}>Redraw</button>}
    </section>
  );
}
