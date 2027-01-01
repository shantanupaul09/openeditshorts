// The project model and every edit that can be made to it. No UI or Tauri code here.

export const SIZES = { "16:9": [1920, 1080], "9:16": [1080, 1920], "1:1": [1080, 1080], "4:5": [1080, 1350] } as const;
export type Aspect = keyof typeof SIZES;

export interface Word { text: string; start: number; end: number }

export interface Media {
  id: string;
  path: string;
  name: string;
  kind: "video" | "audio" | "image" | "graphic";
  duration: number;
  width: number;
  height: number;
  hasAudio: boolean;
  poster: string | null;
  /** Spoken words with source times, once transcribed. */
  words?: Word[];
  graphic?: Graphic;
}

/** An animation drawn by code the AI wrote. It is media, so it can be cut, layered and faded like a video. */
export interface Graphic {
  /** Defines `draw`. Runs only inside the locked-down worker in graphics.ts. */
  code: string;
  brief: string;
  style: string;
  transparent: boolean;
  /** Pictures from the project that it uses. */
  images: string[];
}

export const LOOKS = {
  none: "None", warm: "Warm", cool: "Cool", vivid: "Vivid", faded: "Faded", sepia: "Sepia", mono: "Black and white",
} as const;
export type Look = keyof typeof LOOKS;
export const MOTIONS = { none: "None", in: "Slow zoom in", out: "Slow zoom out" } as const;
export type Motion = keyof typeof MOTIONS;
// The keys are FFmpeg xfade names.
export const TRANSITIONS = {
  none: "Cut", fade: "Crossfade", fadeblack: "Dip to black", wipeleft: "Wipe",
  wiperight: "Wipe back", slideleft: "Slide left", slideright: "Slide right", slideup: "Slide up", slidedown: "Slide down", circleopen: "Circle",
} as const;
export type Transition = keyof typeof TRANSITIONS;
export const FONTS = { clean: "Clean", classic: "Classic", poster: "Poster", marker: "Marker" } as const;
export type Font = keyof typeof FONTS;
export const TITLE_STYLES = { shadow: "Shadow", outline: "Outline", box: "Box", plain: "Plain" } as const;
export type TitleStyle = keyof typeof TITLE_STYLES;
export const ANIMATIONS = { none: "None", fade: "Fade", rise: "Rise", pop: "Pop" } as const;
export type Animation = keyof typeof ANIMATIONS;

export const MASKS = { none: "None", rounded: "Rounded corners", circle: "Circle" } as const;
export type Mask = keyof typeof MASKS;

/** A piece of a source file. `in` and `out` are source seconds. */
interface Piece { id: string; mediaId: string; in: number; out: number; volume: number; fadeIn: number; fadeOut: number; cleanAudio: boolean }

export interface Clip extends Piece {
  speed: number;
  brightness: number;
  contrast: number;
  saturation: number;
  blur: number;
  look: Look;
  rotate: number;
  flip: boolean;
  zoom: number;
  panX: number;
  panY: number;
  motion: Motion;
  /** Background color to make see-through, as #rrggbb, or "" to keep everything. */
  key: string;
  keyRange: number;
  keySoftness: number;
  /** How much of the key color's reflection to take off the subject. */
  keySpill: number;
  /** Parts of the picture to hide on each side, after turning. */
  cropLeft: number;
  cropRight: number;
  cropTop: number;
  cropBottom: number;
  /** How this clip comes in over the one before it. */
  transition: Transition;
  transitionSeconds: number;
}

/** A clip on top of the main track. `start` is timeline seconds; x, y (centre) and scale are % of the frame. */
export interface Overlay extends Clip { start: number; x: number; y: number; scale: number; opacity: number; mask: Mask }

export interface AudioItem extends Piece { start: number }

/** Times are timeline seconds. x and y are the centre, in % of the frame. Size is % of frame height. */
export interface Title {
  id: string; text: string; start: number; end: number; x: number; y: number; size: number;
  color: string; font: Font; style: TitleStyle; animation: Animation;
}

export const CAPTION_STYLES = { highlight: "Highlight each word", box: "Box", shadow: "Shadow" } as const;
export interface Captions { on: boolean; style: keyof typeof CAPTION_STYLES; color: string; size: number; y: number; words: number }

export interface Project {
  version: 1;
  nextId: number;
  aspect: Aspect;
  fit: "contain" | "cover";
  media: Media[];
  clips: Clip[];
  overlays: Overlay[];
  audio: AudioItem[];
  titles: Title[];
  captions: Captions;
}

export const MIN_CLIP = 0.1;

/** Allowed range for each number that sliders and the AI can change. */
export const LIMITS = {
  speed: [0.25, 4], volume: [0, 1], fadeIn: [0, 5], fadeOut: [0, 5],
  brightness: [0, 2], contrast: [0, 2], saturation: [0, 2], blur: [0, 5],
  zoom: [1, 4], panX: [-1, 1], panY: [-1, 1], rotate: [0, 270],
  start: [0, 36000], x: [0, 100], y: [0, 100], scale: [5, 400], opacity: [0, 1], size: [2, 30],
  keyRange: [0.01, 0.5], keySoftness: [0, 0.5], keySpill: [0, 1],
  cropLeft: [0, 0.9], cropRight: [0, 0.9], cropTop: [0, 0.9], cropBottom: [0, 0.9],
} as const;
export type Adjustable = keyof typeof LIMITS;
export type Item = Clip | Overlay | AudioItem | Title;
export type ItemKind = "clip" | "overlay" | "audio" | "title";

const NO_EFFECTS = {
  key: "", keyRange: 0.12, keySoftness: 0.06, keySpill: 0.6, cropLeft: 0, cropRight: 0, cropTop: 0, cropBottom: 0,
};

export const emptyProject = (): Project => ({
  version: 1, nextId: 1, aspect: "16:9", fit: "contain",
  media: [], clips: [], overlays: [], audio: [], titles: [],
  captions: { on: false, style: "highlight", color: "#ffd83d", size: 6, y: 84, words: 5 },
});

export const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
export const clipLength = (c: Piece & { speed?: number }) => (c.out - c.in) / (c.speed ?? 1);
/** Stills can be any length; other files end where they end. */
export const sourceLength = (m: Media) => (m.kind === "image" ? 3600 : m.duration);

// --- Timeline positions ---

export interface Placed { clip: Clip; index: number; start: number; end: number; /** Seconds shared with the clip before. */ overlap: number }

export function place(clips: Clip[]): Placed[] {
  let end = 0;
  return clips.map((clip, index) => {
    const length = clipLength(clip);
    // At most half of either clip, so a clip's two transitions never meet.
    const overlap = index && clip.transition !== "none"
      ? Math.min(clip.transitionSeconds, length / 2, clipLength(clips[index - 1]) / 2) : 0;
    const start = end - overlap;
    end = start + length;
    return { clip, index, start, end, overlap };
  });
}
export const totalLength = (p: Project) => place(p.clips).at(-1)?.end ?? 0;

/** The clip under the playhead. During a transition that is the incoming one. */
export function clipAt(clips: Clip[], time: number): Placed | undefined {
  return place(clips).findLast((p) => p.start <= time + 1e-6);
}

/** Gives each item the first row where it does not overlap another. */
export function rows<T>(items: T[], span: (item: T) => [number, number]): number[] {
  const ends: number[] = [];
  const order = items.map((item, i) => ({ i, span: span(item) })).sort((a, b) => a.span[0] - b.span[0]);
  const result: number[] = [];
  for (const { i, span: [start, end] } of order) {
    let row = ends.findIndex((e) => e <= start + 1e-3);
    if (row < 0) row = ends.length;
    ends[row] = end;
    result[i] = row;
  }
  return result;
}

// --- Loading ---

export function parseProject(json: string): Project {
  let p: Project;
  try {
    p = JSON.parse(json);
  } catch {
    throw new Error("This project file is damaged.");
  }
  if (p?.version !== 1 || ![p.media, p.clips, p.overlays, p.audio, p.titles].every(Array.isArray) || !SIZES[p.aspect] || !p.captions) {
    throw new Error("This is not an OpenEditShorts project, or it was made by a different version.");
  }
  // Projects saved before these settings existed.
  p.clips = p.clips.map((c) => ({ ...NO_EFFECTS, ...c }));
  p.overlays = p.overlays.map((o) => ({ ...NO_EFFECTS, ...o, mask: o.mask ?? "none" }));
  return p;
}

// --- Edits. Each one changes the draft it is given. Callers pass a copy. ---

const newId = (p: Project, prefix: string) => `${prefix}${p.nextId++}`;
const LISTS = { clip: "clips", overlay: "overlays", audio: "audio", title: "titles" } as const;

export function findItem(p: Project, id: string | null): { kind: ItemKind; item: Item } | undefined {
  for (const kind of Object.keys(LISTS) as ItemKind[]) {
    const item = (p[LISTS[kind]] as Item[]).find((x) => x.id === id);
    if (item) return { kind, item };
  }
}
function need(p: Project, id: string) {
  const found = findItem(p, id);
  if (!found) throw new Error(`There is nothing called ${id} on the timeline.`);
  return found;
}
function getClip(p: Project, id: string) {
  const clip = p.clips.find((c) => c.id === id);
  if (!clip) throw new Error(`There is no clip ${id}.`);
  return clip;
}
export function getMedia(p: Project, id: string) {
  const media = p.media.find((m) => m.id === id);
  if (!media) throw new Error(`There is no media file ${id}.`);
  return media;
}

export function addMedia(p: Project, info: Omit<Media, "id">) {
  const existing = p.media.find((m) => m.path === info.path);
  if (existing) return existing;
  const media = { ...info, id: newId(p, "m") };
  p.media.push(media);
  return media;
}

function newClip(p: Project, mediaId: string, prefix: string): Clip {
  const media = getMedia(p, mediaId);
  if (media.kind === "audio") throw new Error(`${media.name} has no picture. Add it as audio instead.`);
  return {
    id: newId(p, prefix), mediaId, in: 0, out: media.duration, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0, cleanAudio: false,
    brightness: 1, contrast: 1, saturation: 1, blur: 0, look: "none", rotate: 0, flip: false,
    zoom: 1, panX: 0, panY: 0, motion: "none", ...NO_EFFECTS, transition: "none", transitionSeconds: 0.5,
  };
}

export function addClip(p: Project, mediaId: string, from = 0, to = getMedia(p, mediaId).duration, index = p.clips.length) {
  const clip = newClip(p, mediaId, "c");
  p.clips.splice(clamp(Math.round(index), 0, p.clips.length), 0, clip);
  trim(p, clip.id, from, to);
  return clip;
}

export function addOverlay(p: Project, mediaId: string, start: number, from = 0, to = getMedia(p, mediaId).duration) {
  const overlay: Overlay = { ...newClip(p, mediaId, "o"), start: Math.max(0, start), x: 75, y: 25, scale: 40, opacity: 1, mask: "none", volume: 0 };
  p.overlays.push(overlay);
  trim(p, overlay.id, from, to);
  return overlay;
}

export function addAudio(p: Project, mediaId: string, start = 0, from = 0, to = getMedia(p, mediaId).duration, volume = 1) {
  const media = getMedia(p, mediaId);
  if (!media.hasAudio) throw new Error(`${media.name} has no sound.`);
  const item: AudioItem = {
    id: newId(p, "a"), mediaId, in: 0, out: media.duration, start: Math.max(0, start),
    volume: clamp(volume, 0, 1), fadeIn: 0, fadeOut: 0, cleanAudio: false,
  };
  p.audio.push(item);
  trim(p, item.id, from, to);
  return item;
}

/** Sets the source in and out points of a clip, overlay or audio item. */
export function trim(p: Project, id: string, from: number, to: number) {
  const { kind, item } = need(p, id);
  if (kind === "title") throw new Error("Titles have no source to trim.");
  const piece = item as Piece;
  const length = sourceLength(getMedia(p, piece.mediaId));
  from = clamp(from, 0, length);
  to = clamp(to, 0, length);
  if (to - from < MIN_CLIP - 1e-9) throw new Error("That would leave nothing of the clip.");
  piece.in = from;
  piece.out = to;
}

const EDGE = "That is too close to the edge of the clip to cut.";

/** Splits at a source time, or at a timeline time for titles. Returns the new right-hand piece. */
export function splitItem(p: Project, id: string, at: number) {
  const { kind, item } = need(p, id);
  if (kind === "title") {
    const t = item as Title;
    if (at - t.start < MIN_CLIP || t.end - at < MIN_CLIP) throw new Error(EDGE);
    const rest = { ...t, id: newId(p, "t"), start: at };
    t.end = at;
    p.titles.splice(p.titles.indexOf(t) + 1, 0, rest);
    return rest;
  }
  const left = item as Clip & { start?: number };
  if (at - left.in < MIN_CLIP || left.out - at < MIN_CLIP) {
    throw new Error(EDGE);
  }
  const right = { ...left, id: newId(p, id[0]), in: at, fadeIn: 0 };
  if (kind === "clip") right.transition = "none";
  else right.start = left.start! + (at - left.in) / (left.speed ?? 1);
  left.out = at;
  left.fadeOut = 0;
  const list = p[LISTS[kind]] as Item[];
  list.splice(list.indexOf(left) + 1, 0, right);
  return right;
}

/** Where an item is on the timeline. */
export function spanOf(p: Project, id: string): [number, number] {
  const { kind, item } = need(p, id);
  if (kind === "clip") {
    const { start, end } = place(p.clips).find((c) => c.clip.id === id)!;
    return [start, end];
  }
  if (kind === "title") return [(item as Title).start, (item as Title).end];
  return [(item as Overlay).start, (item as Overlay).start + clipLength(item as Overlay)];
}
const sourceTime = (p: Project, id: string, time: number) => {
  const { kind, item } = need(p, id);
  return kind === "title" ? time : (item as Piece).in + (time - spanOf(p, id)[0]) * ((item as Clip).speed ?? 1);
};

/** Cuts an item in two at a timeline time. */
export const cutAt = (p: Project, id: string, time: number) => splitItem(p, id, sourceTime(p, id, time));

/** Removes everything in an item before or after a timeline time. */
export function trimTo(p: Project, id: string, time: number, side: "start" | "end") {
  const { kind, item } = need(p, id);
  const [start, end] = spanOf(p, id);
  if (time - start < MIN_CLIP || end - time < MIN_CLIP) throw new Error("Move the playhead inside the clip first.");
  if (kind === "title") return setTitle(p, id, { [side]: time });
  const piece = item as Piece;
  const at = sourceTime(p, id, time);
  if (side === "end") trim(p, id, piece.in, at);
  else {
    trim(p, id, at, piece.out);
    if (kind !== "clip") (item as Overlay).start = time;
  }
}

/** Swaps a clip's source for a file that holds just that part, such as a reversed copy. */
export function swapSource(p: Project, id: string, info: Omit<Media, "id">) {
  const piece = need(p, id).item as Piece;
  const media = addMedia(p, info);
  // Made files end on a whole frame, so they can be a little longer than what they replace.
  Object.assign(piece, { mediaId: media.id, in: 0, out: Math.min(media.duration, piece.out - piece.in) });
}

/** Holds one frame of a clip. `time` is on the timeline and `info` is the picture of that frame. */
export function insertFreeze(p: Project, id: string, time: number, info: Omit<Media, "id">, seconds = 2) {
  const clip = getClip(p, id);
  const index = p.clips.indexOf(clip);
  const [start, end] = spanOf(p, id);
  const media = addMedia(p, info);
  const before = time - start < MIN_CLIP;
  if (!before && end - time >= MIN_CLIP) cutAt(p, id, time);
  const still: Clip = {
    ...clip, id: newId(p, "c"), mediaId: media.id, in: 0, out: seconds, speed: 1, motion: "none", volume: 0, fadeIn: 0, fadeOut: 0,
    transition: "none", cleanAudio: false,
  };
  p.clips.splice(before ? index : index + 1, 0, still);
  return still;
}

/** Overlay size that covers or fits the frame. */
export function frameScale(p: Project, media: Media, rotate = 0) {
  const [w, h] = SIZES[p.aspect];
  const ratio = rotate % 180 ? media.height / media.width : media.width / media.height;
  const across = (ratio * h) / w || 1;
  return clamp((p.fit === "cover" ? Math.max(1, across) : Math.min(1, across)) * 100, ...LIMITS.scale);
}

/** Lifts a main clip onto the overlay track and puts another picture or video in its place. */
export function putBehind(p: Project, id: string, mediaId: string) {
  const clip = getClip(p, id);
  const back = getMedia(p, mediaId);
  if (back.kind === "audio") throw new Error("Choose a picture or a video to go behind.");
  const index = p.clips.indexOf(clip);
  const [start] = spanOf(p, id);
  let left = clipLength(clip);
  const fill: Clip[] = [];
  // Repeat a short background until it is long enough.
  while (left > 1e-3) {
    const length = Math.min(left, sourceLength(back));
    // Never leave a last piece too short to be a clip.
    const take = left - length > 0 && left - length < MIN_CLIP ? length - MIN_CLIP : length;
    fill.push({ ...newClip(p, mediaId, "c"), in: 0, out: take, volume: 0 });
    left -= take;
  }
  Object.assign(fill[0], { transition: clip.transition, transitionSeconds: clip.transitionSeconds });
  p.clips.splice(index, 1, ...fill);
  const overlay: Overlay = {
    ...clip, id: newId(p, "o"), start, x: 50, y: 50, scale: frameScale(p, getMedia(p, clip.mediaId), clip.rotate), opacity: 1, mask: "none",
    zoom: 1, panX: 0, panY: 0, motion: "none", transition: "none",
  };
  p.overlays.unshift(overlay);
  return overlay;
}

export function deleteItem(p: Project, id: string) {
  const { kind, item } = need(p, id);
  const list = p[LISTS[kind]] as Item[];
  list.splice(list.indexOf(item), 1);
}

export function duplicateItem(p: Project, id: string) {
  const { kind, item } = need(p, id);
  const copy = { ...item, id: newId(p, id[0]) } as Item;
  if (kind === "title") {
    const t = copy as Title;
    [t.start, t.end] = [t.end, t.end * 2 - t.start];
  } else if (kind !== "clip") (copy as Overlay).start += clipLength(item as Overlay);
  const list = p[LISTS[kind]] as Item[];
  list.splice(list.indexOf(item) + 1, 0, copy);
  return copy;
}

/** Moves clips so the first lands at `index`, keeping them together. */
export function moveClips(p: Project, ids: string[], index: number) {
  const moving = ids.map((id) => getClip(p, id));
  p.clips = p.clips.filter((c) => !moving.includes(c));
  p.clips.splice(clamp(Math.round(index), 0, p.clips.length), 0, ...moving);
}

/** Changes one number on any item, kept within its limits. */
export function adjust(p: Project, id: string, property: Adjustable, value: number) {
  const { kind, item } = need(p, id);
  const target = item as unknown as Record<string, number>;
  const framing = ["zoom", "panX", "panY"].includes(property);
  if (!(property in item) || (framing && kind === "overlay")) throw new Error(`${property} does not apply to ${kind === "audio" ? "audio" : kind === "title" ? "titles" : kind === "overlay" ? "overlays" : "clips"}.`);
  const [min, max] = LIMITS[property];
  value = clamp(value, min, max);
  if (property === "rotate") value = Math.round(value / 90) * 90;
  // Always leave some picture.
  const facing = ({ cropLeft: "cropRight", cropRight: "cropLeft", cropTop: "cropBottom", cropBottom: "cropTop" } as Record<string, string>)[property];
  if (facing) value = Math.min(value, 0.9 - target[facing]);
  if (property === "start" && kind === "title") target.end += value - target.start;
  target[property] = value;
}

/** Changes anything else on a clip or overlay, such as its look. */
export function setClip(p: Project, id: string, patch: Partial<Pick<Clip, "look" | "motion" | "flip" | "cleanAudio" | "transition" | "transitionSeconds" | "key">> & { mask?: Mask }) {
  const { kind, item } = need(p, id);
  const allowed: string[] | null = { clip: null, overlay: ["look", "flip", "cleanAudio", "key", "mask"], audio: ["cleanAudio"], title: [] }[kind];
  const wrong = Object.keys(patch).find((key) => (allowed ? !allowed.includes(key) : key === "mask"));
  if (patch.key && !/^#[0-9a-f]{6}$/i.test(patch.key)) throw new Error("The background color must look like #00ff00.");
  if (wrong) throw new Error(`That setting does not apply to ${kind === "audio" ? "audio" : `${kind}s`}.`);
  Object.assign(item, patch);
  if (kind !== "audio") (item as Clip).transitionSeconds = clamp((item as Clip).transitionSeconds, 0.1, 3);
}

/** Removes a source range from a main clip, leaving zero, one or two pieces. Returns their ids. */
export function cutRange(p: Project, id: string, from: number, to: number): string[] {
  const clip = getClip(p, id);
  const a = Math.max(from, clip.in);
  const b = Math.min(to, clip.out);
  if (b <= a) return [id];
  const keepLeft = a - clip.in >= MIN_CLIP;
  const keepRight = clip.out - b >= MIN_CLIP;
  if (keepLeft && keepRight) {
    const right = splitItem(p, id, a) as Clip;
    right.in = b;
    return [id, right.id];
  }
  if (keepLeft) clip.out = a;
  else if (keepRight) clip.in = b;
  else {
    deleteItem(p, id);
    return [];
  }
  return [id];
}

export const SILENCE_PADDING = 0.1;

/** Cuts silent source ranges, leaving a little room around speech. Returns the remaining ids. */
export function cutSilence(p: Project, id: string, ranges: [number, number][]): string[] {
  let pieces = [id];
  for (const [from, to] of ranges) {
    const a = from + SILENCE_PADDING;
    const b = to - SILENCE_PADDING;
    if (b - a >= MIN_CLIP) pieces = pieces.flatMap((piece) => cutRange(p, piece, a, b));
  }
  return pieces;
}

/** Moves a clip's sound to its own track, where it can be edited separately. */
export function detachAudio(p: Project, id: string) {
  const placed = place(p.clips).find((x) => x.clip.id === id);
  if (!placed) throw new Error("Choose a clip on the main track.");
  const { clip, start } = placed;
  if (clip.speed !== 1) throw new Error("Set the clip's speed to 1× before separating its sound.");
  const item = addAudio(p, clip.mediaId, start, clip.in, clip.out, clip.volume);
  Object.assign(item, { fadeIn: clip.fadeIn, fadeOut: clip.fadeOut, cleanAudio: clip.cleanAudio });
  clip.volume = 0;
  return item;
}

export const TITLE_DEFAULTS = { x: 50, y: 50, size: 9, color: "#ffffff", font: "clean", style: "shadow", animation: "fade" } as const;

export function addTitle(p: Project, title: Partial<Title> & Pick<Title, "text" | "start" | "end">) {
  const item: Title = { ...TITLE_DEFAULTS, ...title, id: newId(p, "t") };
  p.titles.push(item);
  setTitle(p, item.id, {});
  return item;
}

export function setTitle(p: Project, id: string, patch: Partial<Omit<Title, "id">>) {
  const title = p.titles.find((t) => t.id === id);
  if (!title) throw new Error(`There is no title ${id}.`);
  Object.assign(title, patch);
  title.start = Math.max(0, title.start);
  title.end = Math.max(title.start + MIN_CLIP, title.end);
  for (const key of ["x", "y", "size"] as const) title[key] = clamp(title[key], LIMITS[key][0], LIMITS[key][1]);
  if (!/^#[0-9a-f]{6}$/i.test(title.color)) title.color = "#ffffff";
}

/** Puts a full-screen scene on the main track at the cut nearest to a time. */
export function insertScene(p: Project, mediaId: string, time: number) {
  const cuts = [0, ...place(p.clips).map((c) => c.end)];
  const index = cuts.reduce((best, cut, i) => (Math.abs(cut - time) < Math.abs(cuts[best] - time) ? i : best), 0);
  return addClip(p, mediaId, undefined, undefined, index);
}

/** Puts a full-frame graphic on top of the video. */
export function addFullOverlay(p: Project, mediaId: string, start: number) {
  const overlay = addOverlay(p, mediaId, start);
  return Object.assign(overlay, { x: 50, y: 50, scale: 100 });
}

/** Swaps in a new version of a graphic everywhere it is used. */
export function replaceGraphic(p: Project, id: string, next: Omit<Media, "id">) {
  const media = getMedia(p, id);
  const before = media.duration;
  Object.assign(media, next);
  for (const c of [...p.clips, ...p.overlays].filter((x) => x.mediaId === id)) {
    c.out = c.out >= before - 0.01 ? next.duration : Math.min(c.out, next.duration);
    c.in = Math.min(c.in, c.out - MIN_CLIP);
  }
}

export function removeMedia(p: Project, id: string) {
  p.media = p.media.filter((m) => m.id !== id);
  p.clips = p.clips.filter((c) => c.mediaId !== id);
  p.overlays = p.overlays.filter((c) => c.mediaId !== id);
  p.audio = p.audio.filter((c) => c.mediaId !== id);
}

// --- Captions. Worked out from the transcript each time, so they follow every cut. ---

export interface Caption { start: number; end: number; words: Word[] }

export function captionLines(p: Project): Caption[] {
  const words: Word[] = [];
  const collect = (piece: Piece & { speed?: number }, start: number) => {
    if (!piece.volume) return;
    for (const w of p.media.find((m) => m.id === piece.mediaId)?.words ?? []) {
      const middle = (w.start + w.end) / 2;
      if (middle < piece.in || middle >= piece.out) continue;
      const at = (t: number) => start + (clamp(t, piece.in, piece.out) - piece.in) / (piece.speed ?? 1);
      words.push({ text: w.text, start: at(w.start), end: at(w.end) });
    }
  };
  for (const { clip, start } of place(p.clips)) collect(clip, start);
  for (const item of p.audio) collect(item, item.start);
  words.sort((a, b) => a.start - b.start);

  const lines: Caption[] = [];
  for (const word of words) {
    const line = lines.at(-1);
    const last = line?.words.at(-1);
    if (line && last && line.words.length < p.captions.words && word.start - last.end < 0.7 && !/[.?!।]$/.test(last.text)) {
      line.words.push(word);
      line.end = word.end;
    } else lines.push({ start: word.start, end: word.end, words: [word] });
  }
  // Hold each line until the next one, if it is close, so captions do not flicker.
  lines.forEach((line, i) => {
    const next = lines[i + 1]?.start ?? Infinity;
    line.end = Math.min(next, next - line.end < 0.5 ? next : line.end + 0.2);
  });
  return lines;
}

/** Sentences from a transcript, for reading and correcting. `from` and `to` index into the words. */
export function sentences(words: Word[]) {
  const result: { from: number; to: number; start: number; end: number; text: string }[] = [];
  words.forEach((w, i) => {
    const last = result.at(-1);
    if (last && !/[.?!।]$/.test(words[i - 1].text) && i - last.from < 16 && w.start - words[i - 1].end < 1) {
      last.to = i + 1;
      last.end = w.end;
      last.text += ` ${w.text}`;
    } else result.push({ from: i, to: i + 1, start: w.start, end: w.end, text: w.text });
  });
  return result;
}

/** Replaces a run of words with corrected text, spreading the time by word length. */
export function correctWords(p: Project, mediaId: string, from: number, to: number, text: string) {
  const media = getMedia(p, mediaId);
  const old = media.words!.slice(from, to);
  const next = text.split(/\s+/).filter(Boolean);
  let fixed: Word[];
  if (next.length === old.length) fixed = old.map((w, i) => ({ ...w, text: next[i] }));
  else {
    const start = old[0].start;
    const span = old.at(-1)!.end - start;
    const letters = next.reduce((n, w) => n + w.length, 0);
    let used = 0;
    fixed = next.map((w) => {
      const a = start + (span * used) / letters;
      used += w.length;
      return { text: w, start: a, end: start + (span * used) / letters };
    });
  }
  media.words!.splice(from, to - from, ...fixed);
}

// --- Framing ---

/** The visible part of a turned and cropped picture. `k` scales source pixels to fit or cover a box. */
export function framing(c: Pick<Clip, "rotate" | "cropLeft" | "cropRight" | "cropTop" | "cropBottom">, media: Media) {
  const [w, h] = c.rotate % 180 ? [media.height, media.width] : [media.width, media.height];
  return { full: [w || 16, h || 9], seen: [(w || 16) * (1 - c.cropLeft - c.cropRight), (h || 9) * (1 - c.cropTop - c.cropBottom)] };
}

// --- Color. One definition drives both the CSS preview and the FFmpeg export. ---

type ColorStep = ["saturate" | "sepia" | "hue-rotate", number];
const LOOK_STEPS: Record<Look, ColorStep[]> = {
  none: [],
  warm: [["sepia", 0.32], ["saturate", 1.25]],
  cool: [["hue-rotate", 14], ["saturate", 0.85]],
  vivid: [["saturate", 1.5]],
  faded: [["saturate", 0.6], ["sepia", 0.15]],
  sepia: [["sepia", 0.9]],
  mono: [["saturate", 0]],
};
type ColorSettings = Pick<Clip, "brightness" | "contrast" | "saturation" | "look">;
const colorSteps = (c: ColorSettings): ColorStep[] =>
  [...(c.saturation !== 1 ? [["saturate", c.saturation] as ColorStep] : []), ...LOOK_STEPS[c.look]];

export const colorCss = (c: ColorSettings) =>
  `brightness(${c.brightness}) contrast(${c.contrast}) ` +
  colorSteps(c).map(([f, v]) => `${f}(${v}${f === "hue-rotate" ? "deg" : ""})`).join(" ");

/** The matrices the CSS filter specification defines, multiplied together. */
export function colorMatrix(c: ColorSettings): number[] | null {
  const steps = colorSteps(c);
  if (!steps.length) return null;
  const L = [0.213, 0.715, 0.072];
  const matrix = ([name, v]: ColorStep): number[] => {
    if (name === "saturate") return [0, 1, 2].flatMap((r) => L.map((l, k) => l * (1 - v) + (r === k ? v : 0)));
    if (name === "sepia") {
      const s = [0.393, 0.769, 0.189, 0.349, 0.686, 0.168, 0.272, 0.534, 0.131];
      return s.map((x, i) => x * v + (i % 4 === 0 ? 1 - v : 0));
    }
    const a = (v * Math.PI) / 180;
    const cos = [0.787, -0.715, -0.072, -0.213, 0.285, -0.072, -0.213, -0.715, 0.928];
    const sin = [-0.213, -0.715, 0.928, 0.143, 0.14, -0.283, -0.787, 0.715, 0.072];
    return cos.map((x, i) => L[i % 3] + x * Math.cos(a) + sin[i] * Math.sin(a));
  };
  return steps.map(matrix).reduce((m, n) =>
    m.map((_, i) => [0, 1, 2].reduce((sum, k) => sum + n[Math.floor(i / 3) * 3 + k] * m[k * 3 + (i % 3)], 0)));
}

export function formatTime(seconds: number) {
  const tenths = Math.round(Math.max(0, seconds) * 10);
  const m = Math.floor(tenths / 600);
  return `${m}:${((tenths - m * 600) / 10).toFixed(1).padStart(4, "0")}`;
}
