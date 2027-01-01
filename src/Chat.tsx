import { ArrowUp, Settings2, Square, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { AiSettingsDialog } from "./AiSettings";
import { findBackground } from "./Keyed";
import { type Action, SCHEMA, SYSTEM, type Turn, applyActions, buildPrompt, parseReply } from "./ai";
import { writeGraphic } from "./author";
import { PROVIDERS, askAi, cancelAi, findSilence, hasKey, loadAiSettings, makeMedia, storeAiSettings, toolStatus } from "./backend";
import { clock } from "./clock";
import type { Media, Project } from "./project";
import { type Recipe, findRecipe } from "./recipes";
import { IconButton, message } from "./ui";

interface Props {
  hidden: boolean;
  current: () => Project;
  selected: string | null;
  commit: (p: Project) => void;
  undo: () => void;
  recipe: Recipe | null;
  setRecipe: (r: Recipe | null) => void;
}
interface Message extends Turn { changes?: string[]; failed?: boolean; result?: Project }

const ideas = (p: Project) => p.clips.length
  ? [...(p.overlays.length || p.media.length > 1 ? ["Remove the green screen and put my other clip behind it"] : []), "Cut the silences", "Make it vertical for Reels", "Crossfade between every clip", p.media.some((m) => m.words) ? "Cut it down to the best 30 seconds" : "Add a title for the first 3 seconds"]
  : [];

export function Chat({ hidden, current, selected, commit, undo, recipe, setRecipe }: Props) {
  const [settings, setSettings] = useState(loadAiSettings);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState("");
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState("");
  const log = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const { provider } = settings;

  const check = useCallback(() => {
    let live = true;
    setProblem("");
    const ready = PROVIDERS[provider].tool ? toolStatus(provider)
      : provider === "compatible" ? Promise.resolve()
      : hasKey(provider).then((has) => { if (!has) throw new Error("Add an API key in AI settings."); });
    ready.catch((e) => live && setProblem(message(e)));
    return () => { live = false; };
  }, [provider]);
  useEffect(check, [check]);
  useEffect(() => { if (recipe) field.current!.focus(); }, [recipe]);

  useEffect(() => { log.current?.scrollTo({ top: log.current.scrollHeight }); }, [messages, busy]);
  useEffect(() => {
    const el = field.current!;
    el.style.height = "0";
    el.style.height = `${Math.min(160, el.scrollHeight)}px`;
  }, [input]);

  const send = async () => {
    const request = input.trim();
    if (!request || busy) return;
    const history = messages.filter((m) => !m.failed);
    setMessages((m) => [...m, { role: "user", text: request }]);
    setInput("");
    setBusy(`${PROVIDERS[provider].name} is working out the edit`);
    try {
      const reply = parseReply(await askAi(settings, SYSTEM, buildPrompt(current(), selected, clock.time, history, request, recipe ?? undefined), SCHEMA));
      const done: Message = { role: "assistant", text: reply.reply };
      // Each graphic takes a while to make, so keep it if the edit has to be applied again.
      const made = new Map<Action, Promise<Omit<Media, "id">>>();
      const graphic = (a: Action, p: Project) => {
        const old = a.action === "change_graphic" ? p.media.find((m) => m.id === a.mediaId) : undefined;
        if (!made.has(a)) {
          made.set(a, writeGraphic(p, {
            brief: String(old ? a.change : a.brief), style: old ? old.graphic!.style || null : findRecipe(String(a.style))?.id ?? null,
            seconds: Number(a.seconds ?? 0), onTop: old ? old.graphic!.transparent : a.placement === "on_top" && p.clips.length > 0,
            images: old ? old.graphic!.images : p.media.filter((m) => m.kind === "image").map((m) => m.id),
          }, old, (stage) => setBusy(`${stage}${old ? "" : `: ${String(a.brief).slice(0, 60)}`}`)));
        }
        return made.get(a)!;
      };
      // Start again if the timeline was edited by hand while the audio was being scanned.
      while (reply.actions.length) {
        const base = current();
        const edited = await applyActions(base, reply.actions, {
          findSilence: (id, min) => findSilence(base.media.find((m) => m.id === id)!, min), makeGraphic: graphic, findBackground,
          makeMedia: (m, kind, from, to) => { setBusy(kind === "still" ? "Saving the frame" : "Reversing"); return makeMedia(m, kind, from, to); },
        });
        if (current() !== base) continue;
        commit(edited.project);
        Object.assign(done, { changes: edited.changes, result: edited.project });
        break;
      }
      setMessages((m) => [...m, done]);
      setProblem("");
      setRecipe(null);
    } catch (e) {
      setMessages((m) => [...m, { role: "assistant", text: message(e), failed: true }]);
      // Give the request back, so it does not need to be typed again.
      setInput((typed) => typed || request);
    } finally {
      setBusy("");
    }
  };

  const bubble = (m: Message, i: number) => (
    <div key={i} className={`message ${m.role}${m.failed ? " failed" : ""}`}>
      <p>{m.text}</p>
      {!!m.changes?.length && (
        <ul>
          {m.changes.map((c, j) => <li key={j}>{c}</li>)}
          {m.result && m.result === current() && <li><button onClick={undo}>Undo</button></li>}
        </ul>
      )}
    </div>
  );
  return (
    <section className="chat" aria-label="Chat" hidden={hidden}>
      <header>
        <h2>Chat</h2>
        <button className="provider" onClick={() => setOpen(true)} title={problem || "AI settings"}>
          <i className={problem ? "bad" : ""} />{problem ? "Set up " : ""}{PROVIDERS[provider].name}<Settings2 size={14} />
        </button>
      </header>
      <div className="log" ref={log} aria-live="polite">
        {!messages.length && <p className="hint">{current().clips.length ? "Say what you want changed. Every edit can be undone." : "Import a video, or ask for a motion graphic to start with."}</p>}
        {messages.map(bubble)}
        {busy && <p className="working"><i />{busy}…</p>}
      </div>
      {!messages.length && !busy && !input && (
        <div className="ideas">{ideas(current()).map((i) => <button key={i} onClick={() => { setInput(i); field.current!.focus(); }}>{i}</button>)}</div>
      )}
      <form onSubmit={(e) => { e.preventDefault(); send(); }}>
        {recipe && <span className="recipe-chip">{recipe.name}<IconButton icon={X} label="Stop using this recipe" onClick={() => setRecipe(null)} /></span>}
        <textarea
          ref={field} rows={1} value={input} aria-label="Describe an edit" placeholder={recipe ? "Say what you want from this recipe" : "Describe an edit"}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }}
        />
        {busy
          ? <button type="button" className="send" aria-label="Stop" title="Stop" onClick={() => cancelAi()}><Square size={13} fill="currentColor" /></button>
          : <button className="send" aria-label="Send" disabled={!input.trim()}><ArrowUp size={18} strokeWidth={2.25} /></button>}
      </form>
      {open && <AiSettingsDialog settings={settings} close={() => setOpen(false)} save={(s) => { setSettings(s); storeAiSettings(s); check(); }} />}
    </section>
  );
}
