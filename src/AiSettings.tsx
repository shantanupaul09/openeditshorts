import { type FormEvent, useEffect, useState } from "react";
import { type AiSettings, type Provider, PROVIDERS, hasKey, saveKey, toolStatus } from "./backend";
import { Dialog, message } from "./ui";

type Status = { state: "checking" } | { state: "ready" } | { state: "problem"; text: string };

export function AiSettingsDialog({ settings, save, close }: { settings: AiSettings; save: (s: AiSettings) => void; close: () => void }) {
  const [draft, setDraft] = useState(settings);
  const [status, setStatus] = useState<Partial<Record<Provider, Status>>>({});
  const [key, setKey] = useState("");
  const [stored, setStored] = useState(false);
  const [error, setError] = useState("");
  const { provider } = draft;
  const info = PROVIDERS[provider];
  const ids = Object.keys(PROVIDERS) as Provider[];

  const check = (id: Provider) => {
    setStatus((s) => ({ ...s, [id]: { state: "checking" } }));
    toolStatus(id).then(
      () => setStatus((s) => ({ ...s, [id]: { state: "ready" } })),
      (e) => setStatus((s) => ({ ...s, [id]: { state: "problem", text: message(e) } })),
    );
  };
  useEffect(() => ids.filter((id) => PROVIDERS[id].tool).forEach(check), []);

  useEffect(() => {
    if (info.tool) return;
    let live = true;
    setKey("");
    setStored(false);
    hasKey(provider).then((v) => live && setStored(v), (e) => live && setError(message(e)));
    return () => { live = false; };
  }, [provider]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      if (!info.tool && key.trim()) await saveKey(provider, key);
      save(draft);
      close();
    } catch (err) {
      setError(message(err));
    }
  };

  const option = (id: Provider) => {
    const s = status[id];
    return (
      <label key={id} className="option">
        <input type="radio" name="provider" checked={provider === id} onChange={() => setDraft({ ...draft, provider: id })} />
        <span>{PROVIDERS[id].name}</span>
        {s && <small className={s.state}>{{ checking: "Checking…", ready: "Signed in", problem: "Not ready" }[s.state]}</small>}
      </label>
    );
  };
  const chosen = status[provider];

  return (
    <Dialog title="AI settings" close={close}>
      <form onSubmit={submit}>
        <fieldset><legend>Use an account you are signed in to</legend>{ids.filter((id) => PROVIDERS[id].tool).map(option)}</fieldset>
        <fieldset><legend>Use an API key or your own server</legend>{ids.filter((id) => !PROVIDERS[id].tool).map(option)}</fieldset>

        {info.note && <p className="hint">{info.note} Edits count towards that plan's limits.</p>}
        {chosen?.state === "problem" && (
          <p className="error">{chosen.text} <button type="button" onClick={() => check(provider)}>Check again</button></p>
        )}
        {provider === "compatible" && (
          <label>Server address
            <input value={draft.baseUrl} spellCheck={false} onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })} />
            <small>Works with Ollama, LM Studio, OpenRouter and other servers that support Chat Completions.</small>
          </label>
        )}
        <label>Model
          <input value={draft.models[provider]} spellCheck={false} required={!info.tool} placeholder={info.tool ? "The tool's default" : ""}
            onChange={(e) => setDraft({ ...draft, models: { ...draft.models, [provider]: e.target.value } })} />
        </label>
        {!info.tool && (
          <label>API key{provider === "compatible" && " (if the server needs one)"}
            <input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)}
              placeholder={stored ? "A key is saved. Type to replace it." : ""} />
            {info.keyUrl && <small>Create one at {info.keyUrl}. It is kept in your system keychain, and use is billed separately from a chat subscription.</small>}
          </label>
        )}
        {!info.tool && stored && (
          <button type="button" onClick={() => saveKey(provider, "").then(() => setStored(false), (e) => setError(message(e)))}>Remove saved key</button>
        )}
        <p className="hint">The AI receives your request, the timeline, file names and any transcript. It does not receive your video or audio.</p>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="actions">
          <button type="button" onClick={close}>Cancel</button>
          <button className="primary">Save settings</button>
        </div>
      </form>
    </Dialog>
  );
}
