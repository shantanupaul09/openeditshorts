import { useSyncExternalStore } from "react";

// The playhead lives outside React state so playback does not re-render the whole app.
let time = 0;
let seeks = 0;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

export const clock = {
  get time() { return time; },
  /** Goes up on every jump, so playback knows to move the video too. */
  get seeks() { return seeks; },
  advance(t: number) { time = t; notify(); },
  seek(t: number) { time = Math.max(0, t); seeks++; notify(); },
  subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; },
};
export const useTime = () => useSyncExternalStore(clock.subscribe, () => time);
