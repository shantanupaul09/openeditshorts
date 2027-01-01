import type { LucideIcon } from "lucide-react";
import { type PointerEvent as Press, type ReactNode, useEffect, useRef } from "react";

export const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function IconButton({ icon: Icon, label, onClick, disabled, pressed }: {
  icon: LucideIcon; label: string; onClick: () => void; disabled?: boolean; pressed?: boolean;
}) {
  return (
    <button type="button" className="icon" aria-label={label} title={label} onClick={onClick} disabled={disabled} aria-pressed={pressed}>
      <Icon size={17} strokeWidth={1.75} aria-hidden />
    </button>
  );
}

/** Double-click the label to go back to the starting value. */
export function Slider({ label, value, min, max, step = 0.01, reset, show, onChange }: {
  label: string; value: number; min: number; max: number; step?: number; reset: number;
  show: (n: number) => string; onChange: (n: number) => void;
}) {
  return (
    <label className="slider">
      <span onDoubleClick={() => onChange(reset)} title="Double-click to reset">{label}</span>
      <output>{show(value)}</output>
      <input
        type="range" min={min} max={max} step={step} value={value} aria-valuetext={show(value)}
        style={{ "--fill": `${((value - min) / (max - min)) * 100}%` } as React.CSSProperties}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </label>
  );
}

export function Choice<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: Record<T, string>; onChange: (value: T) => void;
}) {
  return (
    <label className="row">
      <span>{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value as T)}>
        {Object.entries<string>(options).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select>
    </label>
  );
}

export function Segments<T extends string | number>({ label, value, options, onChange }: {
  label: string; value: T; options: [T, string][]; onChange: (value: T) => void;
}) {
  return (
    <div className="segments" role="group" aria-label={label}>
      {options.map(([id, name]) => (
        <button type="button" key={id} aria-pressed={id === value} onClick={() => onChange(id)}>{name}</button>
      ))}
    </div>
  );
}

export function Switch({ label, checked, onChange }: { label: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="row switch">
      <span>{label}</span>
      <input type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

export function Dialog({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current!.showModal(); }, []);
  return (
    <dialog ref={ref} onClose={close} aria-labelledby="dialog-title">
      <h2 id="dialog-title">{title}</h2>
      {children}
    </dialog>
  );
}

/** Follows the pointer until release. `done` is told whether anything moved. */
export function drag(e: Press, move: (dx: number, dy: number) => void, done: (moved: boolean) => void) {
  if (e.button !== 0) return;
  e.preventDefault();
  e.stopPropagation();
  const { clientX: x, clientY: y } = e;
  let moved = false;
  const stop = new AbortController();
  const { signal } = stop;
  window.addEventListener("pointermove", (m) => {
    // Ignore the small slip of a normal click.
    if (!moved && Math.hypot(m.clientX - x, m.clientY - y) < 4) return;
    moved = true;
    move(m.clientX - x, m.clientY - y);
  }, { signal });
  window.addEventListener("pointerup", () => { stop.abort(); done(moved); }, { signal });
  window.addEventListener("pointercancel", () => { stop.abort(); done(false); }, { signal });
}
