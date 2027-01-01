import { getCurrentWebview } from "@tauri-apps/api/webview";
import { FolderOpen, MessageSquare, Save, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Chat } from "./Chat";
import { ExportDialog } from "./ExportDialog";
import { Library, type Tab } from "./Library";
import { Preview } from "./Preview";
import { Timeline } from "./Timeline";
import type { Studio } from "./Motion";
import { type Brief, writeGraphic } from "./author";
import { cancelAi, loadProject, makeMedia, openMedia, pickMedia, saveProject } from "./backend";
import { clock } from "./clock";
import {
  type Media, type Project, addClip, addFullOverlay, addMedia, clipAt, cutAt, deleteItem, duplicateItem, emptyProject, findItem, getMedia, insertFreeze, insertScene, parseProject, replaceGraphic, spanOf, swapSource,
  totalLength, trimTo,
} from "./project";
import type { Recipe } from "./recipes";
import { IconButton, message } from "./ui";
import "./styles.css";

const AUTOSAVE = "openeditshorts-project";
interface History { past: Project[]; present: Project; future: Project[] }

function restore(): Project {
  try {
    return parseProject(localStorage.getItem(AUTOSAVE) ?? "");
  } catch {
    return emptyProject();
  }
}

export default function App() {
  const [history, setHistory] = useState<History>(() => ({ past: [], present: restore(), future: [] }));
  const [ready, setReady] = useState(false);
  const [selected, select] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [notice, notify] = useState("");
  const [exporting, setExporting] = useState(false);
  const [file, setFile] = useState<string | null>(null);
  const [stage, setStage] = useState<string | null>(null);
  const [recipe, setRecipe] = useState<Recipe | null>(null);
  const [tab, setTab] = useState<Tab>("media");
  const [chat, setChat] = useState(true);
  const [cutting, setCutting] = useState(false);
  const [working, setWorking] = useState("");
  const latest = useRef(history);
  const lastEdit = useRef({ key: "", at: 0 });
  const project = history.present;

  const update = useCallback((h: History) => { latest.current = h; setHistory(h); }, []);
  const commit = useCallback((next: Project, key = "") => {
    const { past, present } = latest.current;
    const now = Date.now();
    // Dragging a slider makes many edits. Keep them as one undo step.
    const merge = key !== "" && key === lastEdit.current.key && now - lastEdit.current.at < 800;
    lastEdit.current = { key, at: now };
    update({ past: merge ? past : [...past.slice(-199), present], present: next, future: [] });
    notify("");
  }, [update]);

  const edit = useCallback((change: (p: Project) => void, key?: string) => {
    const next = structuredClone(latest.current.present);
    try {
      change(next);
      commit(next, key);
    } catch (e) {
      notify(message(e));
    }
  }, [commit]);

  const undo = useCallback(() => {
    const { past, present, future } = latest.current;
    lastEdit.current.key = "";
    if (past.length) update({ past: past.slice(0, -1), present: past.at(-1)!, future: [present, ...future] });
  }, [update]);
  const redo = useCallback(() => {
    const { past, present, future } = latest.current;
    lastEdit.current.key = "";
    if (future.length) update({ past: [...past, present], present: future[0], future: future.slice(1) });
  }, [update]);

  /** The app must reopen each file before the preview is allowed to play it. */
  const reopen = useCallback(async (p: Project) => {
    const files = p.media.filter((m) => m.kind !== "graphic");
    const results = await Promise.allSettled(files.map((m) => openMedia(m.path)));
    const missing = files.filter((_, i) => results[i].status === "rejected").map((m) => m.name);
    notify(missing.length ? `Could not open ${missing.join(", ")}. Move the file back to where it was, then reopen the project.` : "");
  }, []);

  useEffect(() => { reopen(latest.current.present).finally(() => setReady(true)); }, [reopen]);

  useEffect(() => {
    // After an undo or a delete, the playhead can be past the end.
    clock.seek(Math.min(clock.time, totalLength(project)));
    const timer = setTimeout(() => {
      try {
        localStorage.setItem(AUTOSAVE, JSON.stringify(project));
      } catch {
        notify("This project is too big to save automatically. Choose Save to keep it in a file.");
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [project]);

  const importFiles = useCallback(async (paths: string[]) => {
    const errors: string[] = [];
    for (const path of paths) {
      try {
        const info = await openMedia(path);
        edit((p) => {
          const first = !p.clips.length;
          const media = addMedia(p, info);
          if (first && media.kind !== "audio") addClip(p, media.id);
        });
      } catch (e) {
        errors.push(`${path.split(/[\\/]/).pop()}: ${message(e)}`);
      }
    }
    if (errors.length) notify(errors.join(" "));
  }, [edit]);

  useEffect(() => {
    const off = getCurrentWebview().onDragDropEvent((e) => {
      if (e.payload.type === "drop") importFiles(e.payload.paths);
    });
    return () => { off.then((f) => f()); };
  }, [importFiles]);

  const actions = useMemo(() => {
    /** The selected item if the playhead is over it, otherwise the main clip there. */
    const under = (p: Project) => {
      const span = findItem(p, selected) && spanOf(p, selected!);
      return span && span[0] < clock.time && clock.time < span[1] ? selected! : clipAt(p.clips, clock.time)?.clip.id;
    };
    const guard = (task: () => Promise<unknown>) => () => { task().catch((e) => notify(message(e))); };
    return {
      split: () => edit((p) => {
        const id = under(p);
        if (id) select(cutAt(p, id, clock.time).id);
      }),
      trimSide: (side: "start" | "end") => edit((p) => {
        const id = under(p);
        if (!id) return;
        const [start] = spanOf(p, id);
        trimTo(p, id, clock.time, side);
        // The rest of a main clip closes up, so stay on the same frame.
        if (side === "start" && findItem(p, id)!.kind === "clip") clock.seek(start);
      }),
      duplicate: () => { if (selected) edit((p) => select(duplicateItem(p, selected).id)); },
      remove: () => { if (selected) { edit((p) => deleteItem(p, selected)); select(null); } },
      importMedia: guard(async () => importFiles(await pickMedia())),
      save: guard(async () => {
        const path = await saveProject(latest.current.present, file);
        if (path) { setFile(path); notify("Saved your project."); }
      }),
      open: guard(async () => {
        const loaded = await loadProject();
        if (!loaded) return;
        const next = parseProject(loaded.contents);
        setPlaying(false);
        select(null);
        setFile(loaded.path);
        await reopen(next);
        const { past, present } = latest.current;
        update({ past: [...past, present], present: next, future: [] });
      }),
    };
  }, [edit, selected, file, importFiles, reopen, update]);

  /** Reversing and freezing make a new file first, so the clip may have changed by the time it is ready. */
  const convert = async (id: string, label: string, kind: "reversed" | "still", from: number, to: number,
    apply: (p: Project, info: Omit<Media, "id">) => void) => {
    const item = findItem(latest.current.present, id)?.item as { mediaId: string } | undefined;
    if (!item) return;
    setWorking(label);
    try {
      const made = await makeMedia(getMedia(latest.current.present, item.mediaId), kind, from, to);
      if ((findItem(latest.current.present, id)?.item as typeof item)?.mediaId === item.mediaId) edit((p) => apply(p, made));
    } catch (e) {
      notify(message(e));
    } finally {
      setWorking("");
    }
  };
  const reverse = (id: string) => {
    const c = findItem(project, id)!.item as { in: number; out: number };
    convert(id, "Reversing", "reversed", c.in, c.out, (p, made) => swapSource(p, id, made));
  };
  const freeze = (id: string) => {
    const c = project.clips.find((x) => x.id === id)!;
    const [start, end] = spanOf(project, id);
    const { time } = clock;
    if (time < start || time > end) return notify("Move the playhead onto this clip, at the frame to hold.");
    const at = c.in + (time - start) * c.speed;
    convert(id, "Saving the frame", "still", at, at, (p, made) => select(insertFreeze(p, id, time, made).id));
  };

  const studio = useMemo<Studio>(() => {
    const draw = async (want: Brief, previous: Media | undefined, apply: (p: Project, media: Omit<Media, "id">) => void) => {
      setStage("Starting");
      try {
        const media = await writeGraphic(latest.current.present, want, previous, setStage);
        edit((p) => apply(p, media));
      } catch (e) {
        notify(message(e));
      } finally {
        setStage(null);
      }
    };
    return {
      stage,
      make: (want, start) => draw(want, undefined, (p, info) => {
        const { id } = addMedia(p, info);
        select((want.onTop && p.clips.length ? addFullOverlay : insertScene)(p, id, start).id);
      }),
      change: (media, brief) => {
        const g = media.graphic!;
        draw({ brief, style: g.style || null, seconds: media.duration, onTop: g.transparent, images: g.images }, media, (p, next) => replaceGraphic(p, media.id, next));
      },
      stop: () => { cancelAi(); },
    };
  }, [stage, edit]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const at = e.target as HTMLElement;
      if (at.closest("dialog, textarea, select, input:not([type=range]):not([type=checkbox]), [contenteditable]")) return;
      const key = e.key.toLowerCase();
      const total = totalLength(latest.current.present);
      if (e.metaKey || e.ctrlKey) {
        const run = { z: e.shiftKey ? redo : undo, d: actions.duplicate, s: actions.save, o: actions.open, i: actions.importMedia }[key];
        if (!run) return;
        run();
      } else if (key === " " && at.tagName !== "BUTTON" && at.tagName !== "INPUT") {
        if (!total) return;
        if (clock.time >= total - 0.01) clock.seek(0);
        setPlaying((p) => !p);
      } else if (key === "s") actions.split();
      else if (key === "q" || key === "w") actions.trimSide(key === "q" ? "start" : "end");
      else if (key === "v" || key === "c") setCutting(key === "c" && total > 0);
      else if (key === "backspace" || key === "delete") actions.remove();
      else if (key === "escape") { if (cutting) setCutting(false); else select(null); }
      else if ((key === "arrowleft" || key === "arrowright") && at.tagName !== "INPUT") {
        const by = (e.shiftKey ? 1 : 1 / 30) * (key === "arrowleft" ? -1 : 1);
        clock.seek(Math.min(total, clock.time + by));
      } else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo, actions, cutting]);

  if (!ready) return null;
  const open = (id: string | null) => {
    select(id);
    // Looks and Transitions act on the selected clip, so leave those open.
    if (id) setTab((t) => (t === "looks" || t === "transitions" ? t : "edit"));
  };
  const shared = { project, selected, select, edit, notify, studio };
  return (
    <div className={`app${chat ? "" : " no-chat"}`}>
      <header className="topbar">
        <h1><img src="/logo.svg" alt="" />OpenEditShorts</h1>
        <IconButton icon={FolderOpen} label="Open project (⌘O)" onClick={actions.open} />
        <IconButton icon={Save} label="Save project (⌘S)" onClick={actions.save} />
        <span className="file">{file?.split(/[\\/]/).pop()?.replace(/\.openedit$/, "") ?? "Untitled project"}</span>
        <div className="notice" role="status">
          {notice && <p>{notice}<IconButton icon={X} label="Dismiss" onClick={() => notify("")} /></p>}
        </div>
        <button className="tool" aria-pressed={chat} title={chat ? "Hide the chat" : "Show the chat"} onClick={() => setChat(!chat)}><MessageSquare size={15} />Chat</button>
        <button className="primary" disabled={!project.clips.length} onClick={() => { setPlaying(false); setExporting(true); }}>Export video</button>
      </header>
      <Library
        {...shared} tab={tab} setTab={setTab} open={open} pickRecipe={(r) => { setChat(true); setRecipe(r); }} importMedia={actions.importMedia}
        working={working} reverse={reverse} freeze={freeze}
      />
      <Preview {...shared} select={open} playing={playing} setPlaying={setPlaying} />
      <Chat hidden={!chat} current={() => latest.current.present} selected={selected} commit={commit} undo={undo} recipe={recipe} setRecipe={setRecipe} />
      <Timeline
        {...shared} select={open} cutting={cutting} setCutting={setCutting} split={actions.split} trimSide={actions.trimSide} duplicate={actions.duplicate} remove={actions.remove}
        undo={history.past.length ? undo : undefined} redo={history.future.length ? redo : undefined}
      />
      {exporting && <ExportDialog project={project} close={() => setExporting(false)} notify={notify} />}
    </div>
  );
}
